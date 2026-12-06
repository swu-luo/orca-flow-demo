"""Deploy the merged SHA to the demo Worker. Cloudflare stores the recovery receipt."""

import json
import os
import re
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

NAME = "orca-flow-demo"
SHA = re.compile("[a-f0-9]{40}")
UUID = re.compile("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


def api(route):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch("[a-f0-9]{32}", account):
        raise ValueError("Invalid Cloudflare account ID")
    req = Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/workers/{route}",
        headers={"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"]},
    )
    with urlopen(req, timeout=30) as response:
        data = json.load(response)
    if not data["success"]:
        raise RuntimeError("Cloudflare API request failed")
    return data["result"]


def wrangler(*args):
    subprocess.run(
        ["node", "node_modules/wrangler/bin/wrangler.js", *args, "--name", NAME],
        check=True,
    )


def latest():
    data = api(f"scripts/{NAME}/deployments")["deployments"]
    if not data:
        raise RuntimeError("Worker has no deployment history")
    return max(data, key=lambda x: x["created_on"])


def serving(deployment):
    active = [v for v in deployment["versions"] if v["percentage"] > 0]
    if len(active) != 1 or active[0]["percentage"] != 100:
        raise RuntimeError("Expected one active demo version at 100%")
    return active[0]["version_id"]


def revision(version):
    if not UUID.fullmatch(version):
        raise ValueError("Invalid Worker version")
    record = api(f"scripts/{NAME}/versions/{version}")
    message = record.get("annotations", {}).get("workers/message", "")
    sha = message.removeprefix("orca-flow ")
    if not message.startswith("orca-flow ") or not SHA.fullmatch(sha):
        raise RuntimeError(
            "Existing Worker version lacks this demo’s release annotation"
        )
    return sha


def smoke(version, sha):
    for i in range(6):
        result = subprocess.run(
            [
                "node",
                "scripts/smoke.mjs",
                os.environ["DEMO_URL"],
                sha,
                version,
                "baseline" if sha == os.environ["ORCA_BASELINE_SHA"] else "feature",
            ]
        )
        if result.returncode == 0:
            return
        if i < 5:
            time.sleep(5)
    raise RuntimeError("Public browser and version verification failed")


def previous(deployment):
    marker = deployment.get("annotations", {}).get("workers/message", "")
    match = re.fullmatch(r"orca-flow deploy [0-9a-f]{40} previous (\S+)", marker)
    if not match or not UUID.fullmatch(match[1]):
        raise RuntimeError("No verified predecessor recorded for this deployment")
    return match[1]


def rollback(candidate, old, drill=False):
    if serving(latest()) != candidate:
        raise RuntimeError("Deployment changed concurrently before rollback")
    reason = "drill" if drill else "failed"
    wrangler(
        "rollback",
        old,
        "--yes",
        "--message",
        f"orca-flow {reason} {candidate} restored {old}",
    )
    smoke(old, revision(old))


def release(action, sha):
    if not SHA.fullmatch(sha) or not SHA.fullmatch(os.environ["ORCA_BASELINE_SHA"]):
        raise ValueError("Full commit SHA required")
    domain = api("subdomain")["subdomain"]
    url = urlsplit(os.environ["DEMO_URL"])
    if (url.scheme, url.netloc, url.path.rstrip("/"), url.query, url.fragment) != (
        "https",
        f"{NAME}.{domain}.workers.dev",
        "",
        "",
        "",
    ):
        raise ValueError(
            "Public URL must identify this account’s independent demo Worker"
        )
    try:
        deployment = latest()
    except HTTPError as e:
        if (
            e.code != 404
            or action != "bootstrap"
            or sha != os.environ["ORCA_BASELINE_SHA"]
        ):
            raise
        wrangler(
            "deploy",
            "--var",
            "BUILD_SHA:" + sha,
            "--tag",
            sha[:12],
            "--message",
            "orca-flow " + sha,
        )
        deployment = latest()
    current = serving(deployment)
    current_sha = revision(current)
    if action == "bootstrap":
        if not sha == current_sha == os.environ["ORCA_BASELINE_SHA"]:
            raise RuntimeError("Existing deployment is outside this baseline")
        smoke(current, sha)
        return
    if action == "drill":
        # Resume a drill interrupted after the healthy predecessor began serving.
        interrupted = re.fullmatch(
            r"orca-flow drill (\S+) restored (\S+)",
            deployment.get("annotations", {}).get("workers/message", ""),
        )
        if (
            interrupted
            and interrupted[2] == current
            and revision(interrupted[1]) == sha
        ):
            smoke(current, current_sha)
            target = interrupted[1]
            wrangler(
                "versions",
                "deploy",
                target + "@100%",
                "--yes",
                "--message",
                f"orca-flow deploy {sha} previous {current}",
            )
            try:
                smoke(target, sha)
            except RuntimeError:
                rollback(target, current)
                raise
            return
        if current_sha != sha:
            raise RuntimeError("Drill requires main to match the active deployment")
        smoke(current, sha)
        old = previous(deployment)
        rollback(current, old, drill=True)
        if serving(latest()) != old:
            raise RuntimeError("Serving version changed during drill")
        wrangler(
            "versions",
            "deploy",
            current + "@100%",
            "--yes",
            "--message",
            f"orca-flow deploy {sha} previous {old}",
        )
        try:
            smoke(current, sha)
        except RuntimeError:
            rollback(current, old)
            raise
        return
    if current_sha == sha:
        try:
            smoke(current, sha)
        except RuntimeError:
            rollback(current, previous(deployment))
            raise
        return
    smoke(current, current_sha)
    marker = "orca-flow " + sha

    def candidates():
        return [
            v["id"]
            for v in api(f"scripts/{NAME}/versions?deployable=true&per_page=100")[
                "items"
            ]
            if v.get("annotations", {}).get("workers/message") == marker
        ]

    versions = candidates()
    if not versions:
        wrangler(
            "versions",
            "upload",
            "--var",
            "BUILD_SHA:" + sha,
            "--tag",
            sha[:12],
            "--message",
            marker,
        )
        versions = candidates()
    if len(versions) != 1 or revision(versions[0]) != sha:
        raise RuntimeError("Cannot identify one uploaded version for this commit")
    candidate = versions[0]
    history = api(f"scripts/{NAME}/deployments")["deployments"]
    if any(
        d.get("annotations", {})
        .get("workers/message", "")
        .startswith(f"orca-flow failed {candidate} restored ")
        for d in history
    ):
        raise RuntimeError(
            "This version failed public verification and was rolled back. Publish a corrected commit."
        )
    if serving(latest()) != current:
        raise RuntimeError("Serving version changed during upload")
    wrangler(
        "versions",
        "deploy",
        candidate + "@100%",
        "--yes",
        "--message",
        f"orca-flow deploy {sha} previous {current}",
    )
    try:
        smoke(candidate, sha)
    except RuntimeError:
        rollback(candidate, current)
        raise


if __name__ == "__main__":
    action, commit = sys.argv[1:]
    if action not in {"bootstrap", "release", "drill"}:
        raise SystemExit("Unknown release action")
    release(action, commit)
