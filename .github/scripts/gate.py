#!/usr/bin/env python3
"""Copy apex-login.js into every bundled app and wire it into each page.

The script is safe to run more than once: pages that already carry the tag are
counted as gated, not skipped. It only fails when there are no app pages at all,
which means the bundle layout is wrong.
"""
import pathlib
import shutil
import sys

root = pathlib.Path("dist")
gate = root / "apex-login.js"
if not gate.exists():
    sys.exit("::error::dist/apex-login.js is missing - the shell must ship the gate")

# The Apex suite apps live in this repo and sign in against PocketBase through
# shared/apex-net.js. Adding the Firebase gate to them would wall them off from
# their own server, so they are left alone.
SUITE = {"chat", "feed", "wallet", "files", "server"}

tag = '<script src="./apex-login.js"></script>'

pages = 0        # app pages that exist
gated = 0        # pages the gate is wired into after this run
already = 0      # pages that already had it
injected = 0     # pages changed by this run
missing = []     # app directories without a root index.html
suite = 0        # suite apps deliberately left alone

apps_dir = root / "apps"
if not apps_dir.is_dir():
    sys.exit("::error::dist/apps is missing - the bundle did not run")

for app in sorted(p for p in apps_dir.iterdir() if p.is_dir()):
    index = app / "index.html"
    if not index.exists():
        missing.append(app.name)
        continue

    # A suite app is a real app page; it just does not take the gate. Counting
    # it keeps a suite-only bundle from failing the "no pages" check, while the
    # gated total stays honest.
    pages += 1
    if app.name in SUITE:
        suite += 1
        continue

    shutil.copyfile(gate, app / "apex-login.js")

    html = index.read_text(encoding="utf-8")
    if "apex-login.js" in html:
        already += 1
        gated += 1
        continue

    if "</body>" in html:
        html = html.replace("</body>", tag + "\n</body>", 1)
    else:
        html = html.rstrip() + "\n" + tag + "\n"
    index.write_text(html, encoding="utf-8")
    injected += 1
    gated += 1

print(
    f"app pages: {pages} | gated: {gated} "
    f"(injected {injected}, already gated {already}) | "
    f"suite apps left on PocketBase auth: {suite}"
)

if missing:
    print(f"::warning::no index.html at the root of: {', '.join(missing)}")

if pages == 0:
    sys.exit("::error::No app pages found - check the bundle layout")

print("::notice::gate check passed")
