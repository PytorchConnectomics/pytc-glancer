#!/usr/bin/env python3
"""Show a person a Neuroglancer view, ask about its segments, and read the answers.

    glance.py add STUDY VIEW --title TITLE          VIEW is a Neuroglancer link or a state .json file
    glance.py ask KEY items.json --question TEXT --choices "Merged,Split,Fine"
    glance.py answers KEY                           prints JSON; exits 3 while questions are open

`add` updates the glance of the same title if there is one, and prints its key and page.
items.json is a list of segment ids, or of {"id": "123", "centroid_um": [z, y, x], ...};
with a centroid the viewer flies to each segment. voxels, volume_um3, radius_um, length_um
and margin are shown beside it.
The person answers on the page with the number keys. Answers are saved as they go.

GLANCER_URL, GLANCER_ENV and GLANCER_ACCOUNT set the app, its credential file and the account.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from add_glances import DEFAULT_VIEWER, open_session, read_credentials  # noqa: E402

BASE = os.environ.get("GLANCER_URL", "http://127.0.0.1:3102")
ENV = os.environ.get("GLANCER_ENV", os.path.expanduser("~/.config/pytc-glancer/pytc-glancer.env"))


def call(session, method, path, body=None):
    request = urllib.request.Request(f"{BASE}/api/{path}", method=method, headers={"Content-Type": "application/json"},
                                     data=None if body is None else json.dumps(body).encode())
    try:
        return json.load(session.open(request))
    except urllib.error.HTTPError as error:
        if error.code == 404 and method == "GET":
            return None
        raise SystemExit(f"{method} {path}: {error.code} {error.read().decode()[:500]}")


def add(session, args):
    study = call(session, "GET", f"studies/{args.study}") or sys.exit(f"no study {args.study} in this account")
    link = args.view
    if not link.startswith("https://"):
        with open(link) as handle:
            link = f"{DEFAULT_VIEWER}#!{json.dumps(json.load(handle))}"
    glance = call(session, "POST", "glances", {"study_id": study["id"], "url": link, "title": args.title}) \
        if not (same := [g for g in study["glances"] if g["title"] == args.title]) else same[0]
    if same:
        state = link.split("#!", 1)[1]
        call(session, "PATCH", f"glances/{glance['short_key']}",
             {"state": json.loads(state if state.startswith("{") else urllib.parse.unquote(state))})
    print(json.dumps({"key": glance["short_key"], "page": f"{BASE}/study/{study['slug']}/glance/{glance['short_key']}",
                      "updated": bool(same)}))


def ask(session, args):
    if call(session, "GET", f"glances/{args.key}/report?raw=1") and not args.replace:
        raise SystemExit("this glance already carries a report; ask on a new glance, or pass --replace")
    with open(args.items) as handle:
        items = [item if isinstance(item, dict) else {"id": item} for item in json.load(handle)]
    items = [{**item, "id": str(item["id"])} for item in items]
    choices = [{"id": re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_"), "label": label.strip(), "voxels": 0}
               for label in args.choices.split(",")]
    call(session, "PUT", f"glances/{args.key}/report", {
        "version": 1, "notes": args.question, "segmentation": args.layer, "choices": [c["id"] for c in choices],
        "classes": [{"id": "to_answer", "label": "To answer", "voxels": 0, "segments": items}, *choices]})
    print(json.dumps({"key": args.key, "asked": len(items), "choices": [c["id"] for c in choices]}))


def answers(session, args):
    report = call(session, "GET", f"glances/{args.key}/report?raw=1") or sys.exit(f"nothing was asked on {args.key}")
    verdicts = call(session, "GET", f"glances/{args.key}/review")["class_review"]
    asked = {s["id"]: entry["id"] for entry in report["classes"] for s in entry["segments"]
             if entry["id"] not in report.get("choices", [])}
    given = [{"id": i, "answer": v["to"] or v["verdict"], "at": v["at"]} for i, v in verdicts.items() if i in asked]
    print(json.dumps({"question": report["notes"], "asked": len(asked), "open": len(asked) - len(given),
                      "answers": given}, indent=1))
    return 0 if len(given) == len(asked) else 3


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--account", default=os.environ.get("GLANCER_ACCOUNT", ""))
    commands = parser.add_subparsers(required=True)
    one = commands.add_parser("add")
    one.add_argument("study"), one.add_argument("view"), one.add_argument("--title", required=True)
    one.set_defaults(run=add)
    one = commands.add_parser("ask")
    one.add_argument("key"), one.add_argument("items"), one.add_argument("--question", required=True)
    one.add_argument("--choices", required=True, help="comma-separated answers, in number-key order")
    one.add_argument("--layer", help="segmentation layer the ids belong to (default: the first)")
    one.add_argument("--replace", action="store_true", help="replace the report already on this glance")
    one.set_defaults(run=ask)
    one = commands.add_parser("answers")
    one.add_argument("key")
    one.set_defaults(run=answers)
    args = parser.parse_args()
    return args.run(open_session(BASE, read_credentials(ENV, args.account)), args)


if __name__ == "__main__":
    sys.exit(main())
