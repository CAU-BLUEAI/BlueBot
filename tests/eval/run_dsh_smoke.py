"""Run a real DSH process against synthetic WeCom frames and a loopback model.

From the repository root, with Python 3.9+, Node 24+ and npm on PATH:
    python tests/eval/run_dsh_smoke.py

By default each run installs the pinned DSH and the packed plugin into a
temporary directory. To reuse an installed DSH, pass --dsh-bin PATH/TO/dsh/lib/bin.js.
Pass --package PATH/TO/dsh-bluebot.tgz to test a release tarball.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
DSH_VERSION = "0.2.2-rc.2"


def write_json(file, data):
    file.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def run(work, args):
    cli = args.dsh_bin
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    node = shutil.which("node")
    if not npm or not node:
        raise RuntimeError("Node 24+ and npm are required")
    # No install lifecycle scripts run, and the plugin is always installed
    # through npm into the temporary web profile, exactly like a release.
    def install(prefix, spec):
        subprocess.run([npm, "install", "--ignore-scripts", "--no-audit",
                        "--no-fund", "--prefix", str(prefix), str(spec)], check=True, cwd=work)

    if not cli:
        prefix = work / "cli"
        prefix.mkdir()
        install(prefix, "@deepseek-ai/dsh@" + DSH_VERSION)
        cli = prefix / "node_modules/@deepseek-ai/dsh/lib/bin.js"
    if not cli.is_file() or json.loads((cli.parents[1] / "package.json").read_text())["version"] != DSH_VERSION:
        raise RuntimeError(f"Expected @deepseek-ai/dsh {DSH_VERSION} lib/bin.js")

    home = work / "runtime/dsh-home"
    profile = home / "profiles/web"
    profile.mkdir(parents=True)
    shutil.copytree(ROOT / "profile/skills", home / "skills")
    write_json(profile / "package.json", {
        "name": "bluebot-smoke-profile", "private": True,
        "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-bluebot"]}},
    })
    for name in ("cordis.yml", "cordis.patch.yml"):
        (profile / name).write_text("[]\n", encoding="utf-8")
    tarball = args.package
    if not tarball:
        packed = subprocess.check_output([npm, "pack", "--ignore-scripts", "--json",
                                          "--pack-destination", str(work)], cwd=ROOT / "dsh-plugins/dsh-bluebot")
        tarball = work / json.loads(packed)[0]["filename"]
    install(profile, tarball)

    # DSH also checks its current working directory for credentials. Both it
    # and the user home are private to this run. No repository .env is copied.
    user_home = work / "user"
    user_home.mkdir()
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG")
           if k in os.environ}
    env.update(HOME=str(user_home), USERPROFILE=str(user_home), DSH_HOME=str(home),
               BLUEBOT_REPO_ROOT=str(work), BLUEBOT_SMOKE_MODEL_KEY="local-test",
               DSH_TELEMETRY_DISABLED="1")
    write_json(work / "runtime/bluebot.config.json", {
        "turnIdleMs": 5000, "allowedUsers": ["fixture-member"], "defaultModelProvider": "fixture-local", "defaultModelId": "fixture",
    })
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    command = [node, "--import", (ROOT / "tests/eval/dsh-smoke-fixture.mjs").as_uri(),
               str(cli), "--profile", "web", "--patch", str(ROOT / "profile/patches/bluebot.patch.yml"),
               "--patch", str(work / "model.patch.yml"), "--host", "127.0.0.1", "--port", str(port), "--no-open"]
    output = work / "result.json"
    # DSH prints a one-time console URL on startup. Keep it in the temp dir.
    with (work / "dsh.log").open("wb") as log:
        process = subprocess.Popen(command, cwd=home, env=env, stdout=log, stderr=log)
        try:
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline and not output.exists() and process.poll() is None:
                time.sleep(.15)
            if not output.exists():
                raise RuntimeError(f"DSH smoke did not finish in time (exit {process.poll()})")
            result = json.loads(output.read_text(encoding="utf-8"))
            if not result.get("ok"):
                raise RuntimeError(result.get("error", "fixture failed"))
            print(json.dumps(result, ensure_ascii=False, indent=2))
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dsh-bin", type=Path, help="Preinstalled DSH lib/bin.js")
    parser.add_argument("--package", type=Path, help="Release plugin tgz (default: pack source)")
    args = parser.parse_args()
    args.dsh_bin = args.dsh_bin and args.dsh_bin.resolve()
    args.package = args.package and args.package.resolve()
    with tempfile.TemporaryDirectory(prefix="bluebot-dsh-smoke-") as folder:
        run(Path(folder), args)
