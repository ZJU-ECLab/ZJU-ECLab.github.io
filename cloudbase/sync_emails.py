"""Add missing progress login addresses using the authenticated CloudBase CLI."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess

import yaml


HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "content" / "data"
COLLECTION = "member_identities"


def roster_emails():
    """Only use exact matches on both names, with stable IDs from members.yml."""
    people = yaml.safe_load((DATA / "people.yml").read_text(encoding="utf-8"))
    roster = yaml.safe_load((DATA / "members.yml").read_text(encoding="utf-8"))
    profiles = {}
    for group in people["groups"]:
        for person in group["members"]:
            key = (person["name_en"], person.get("name_zh"))
            if key in profiles:
                raise ValueError(f"Duplicate People profile for {key}")
            profiles[key] = person.get("email", "").strip().lower()

    emails = {}
    seen = set()
    for member in roster["members"]:
        member_id = member["id"]
        if member_id in seen:
            raise ValueError(f"Repeated member ID: {member_id}")
        seen.add(member_id)
        key = (member["name_en"], member.get("name_zh"))
        profile = profiles.get(key, "")
        email = member.get("email", "").strip().lower() or profile
        if not email:
            print(f"No email for {member_id}, skipping")
            continue
        if profile and profile != email:
            raise ValueError(f"Conflicting addresses for {member_id}")
        if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            raise ValueError(f"Invalid address for {member_id}")
        if email in emails.values():
            raise ValueError(f"Duplicate address for {member_id}")
        emails[member_id] = email
    return emails


def execute(env_id, operation, command):
    payload = [{"TableName": COLLECTION, "CommandType": operation,
                "Command": json.dumps(command)}]
    result = subprocess.run(
        ["tcb", "db", "nosql", "execute", "-e", env_id, "--json",
         "--command", json.dumps(payload)],
        cwd=HERE, stdout=subprocess.PIPE, text=True,
    )
    if result.returncode:
        raise RuntimeError(f"CloudBase {operation} failed. Check your tcb login.")
    return json.loads(result.stdout)["data"]["results"][0]


def pending_updates(env_id, emails):
    # Do not read phone numbers, auth UIDs or project contents.
    rows = execute(env_id, "QUERY", {
        "find": COLLECTION, "filter": {}, "limit": 1000,
        "projection": {"_id": 0, "member_id": 1, "email": 1},
    })
    if len(rows) >= 1000:
        raise ValueError("Identity query may be incomplete")
    current = {}
    for row in rows:
        key = row["member_id"]
        if key in current:
            raise ValueError(f"Duplicate private record for {key}")
        current[key] = row.get("email")

    updates = []
    for member_id, email in emails.items():
        if any(k != member_id and v and v.strip().lower() == email
               for k, v in current.items()):
            raise ValueError(f"Address already belongs to another member: {member_id}")
        if current.get(member_id) == email:
            continue
        if current.get(member_id):
            raise ValueError(f"Review existing address for {member_id} before changing it")
        if member_id in current:
            # Only fill an empty field. Keep every other key and binding intact.
            updates.append({
                "q": {"member_id": member_id, "email": current[member_id]},
                "u": {"$set": {"email": email}},
            })
        else:
            # A new member may never have had an SMS account.
            updates.append({
                "q": {"member_id": member_id},
                "u": {"$setOnInsert": {
                    "email": email, "created_at": datetime.now(timezone.utc).isoformat(),
                }},
                "upsert": True,
            })
    return updates


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write and verify missing emails")
    args = parser.parse_args()
    env_id = json.loads((HERE / "cloudbaserc.json").read_text())["envId"]
    emails = roster_emails()
    updates = pending_updates(env_id, emails)
    print(f"{env_id}: {len(emails)} roster addresses, {len(updates)} pending changes")
    for update in updates:
        action = "Add member" if update.get("upsert") else "Add email"
        print(action, update["q"]["member_id"])
    if args.apply and updates:
        execute(env_id, "UPDATE", {"update": COLLECTION, "updates": updates})
        if pending_updates(env_id, emails):
            raise RuntimeError("Incomplete update. Review the private identity collection.")
        print(f"Verified {len(emails)} member addresses.")


if __name__ == "__main__":
    main()
