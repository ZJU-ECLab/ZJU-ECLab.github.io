# CloudBase email login for the progress board

Members open `/progress/`, enter their registered email address and use the
six-digit code sent by [CloudBase Auth](https://docs.cloudbase.net/authentication-v2/method/email-login).
All board requests use authenticated Web SDK calls to `progress-api`.

```
Browser (/progress/)
  email + code ──▶ CloudBase Auth
                        │ verified UUID
  callFunction(progress-api)
              │
    member_identities (admin-only)
              │ member_id
    projects · project_members · progress_entries · project_plans
```

## Identity flow

1. The browser calls `getVerification({ email })` and `signInWithEmail`. A
   verification request applies only to its original address.
2. After sign-in the browser passes the trimmed, lowercase email to
   `/auth/me`. CloudBase injects the signed-in user's UUID into the function.
3. For a new account the function checks the address against the login email
   in CloudBase's admin Auth directory. If that field is missing it verifies
   that a reverse `EMAIL` lookup returns the same UUID.
4. Exactly one private record must match the address. The function fills its
   empty `email_auth_uid` field and returns the existing roster `member_id`.
   A conflicting binding or an unknown address prevents access.

On refresh and subsequent board operations the function looks up the UUID
in either `email_auth_uid` or the original `auth_uid`. It rejects ambiguous
matches. An existing phone session and a new email account can therefore
share a member ID, even when CloudBase assigns different UUIDs. The original
phone login request format is still supported for older clients.

Membership, authorship, deadlines and history stay keyed to stable member IDs.
The browser never receives the private identity collection or chooses its own
editing identity. A successful email code alone does not grant board access.

## Files

| Path | Role |
|------|------|
| `assets/progress.js`, `templates/progress.html` | Login form, session handling and board UI |
| `cloudbase/functions/progress-api/index.js` | Verified member lookup and board operations |
| `cloudbase/functions/progress-api/package.json` | CloudBase Node SDK and a Node 16 compatible version of `sax` |
| `cloudbase/cloudbaserc.json` | Function deployment settings |
| `cloudbase/sync_emails.py` | Explicit, admin-only import of roster login emails |
| `content/pages/progress.md` | Public environment ID, region, function name and Web SDK script |
| `content/data/members.yml` | Stable roster and optional public email for a member without a People page address |
| `content/data/people.yml` | Current public member profiles and contact emails |

## CloudBase setup

The environment is `eclab-progress-d9gm1x6ro276d951a` in Shanghai.

### 1. Enable email verification

In **身份认证 → 登录方式 → 邮箱验证码 → 配置发件邮箱**, select
**开启邮件代发** or configure a custom SMTP sender. Save and enable email
login. The built-in sender has a daily sending limit.

### 2. Confirm Web safe domains

**环境配置 → 安全来源 / 安全域名** must include `zju-eclab.github.io` for
production and `localhost:8000` for the standard local preview. Changes can
take about ten minutes to apply.

### 3. Configure the private identity collection

Set `projects`, `project_members`, `progress_entries`, `project_plans` and
`member_identities` to **仅管理端可读写 (ADMINONLY)**.

An email-only identity starts with the following fields.

```json
{
  "member_id": "roster-slug-from-members-yml",
  "email": "member@example.org",
  "created_at": "2026-12-30T00:00:00.000Z"
}
```

Use one row per active member. Keep `email_auth_uid` empty or absent until
first sign-in. Preserve any existing `auth_uid` and `phone_e164` fields.

#### Import current public emails

Install the CloudBase CLI and run `tcb login`. From the repository root,
preview the changes first. Check the environment and the member IDs in the
output before running the second command.

```bash
nix develop --command python3 cloudbase/sync_emails.py
nix develop --command python3 cloudbase/sync_emails.py --apply
```

The script matches both Chinese and English names exactly across the two YAML
files, using the stable ID from `members.yml`. If a profile has no email, a
public `email` field in `members.yml` can supply it. The script skips missing
addresses, rejects duplicate or conflicting mappings, fills empty fields and
creates rows for new members. It checks the result after writing. It never
changes an existing address or account binding. The site build does not run
this script or include login addresses in the board roster.

Keep private addresses only in the admin collection. The source repository is
public. To change an address, verify the new address and member independently,
check for duplicate mappings, then update the private email and clear its old
`email_auth_uid` together. Review the original phone link separately. To
revoke all board access, remove the private identity row and exclude the member
from future imports. Retain their stable ID in `members.yml` for history.

### 4. Require login for client function calls

Console → **云函数 → 权限控制** must require a non-anonymous user. The current
environment already has this rule:

```json
{
  "*": {
    "invoke": "auth != null && auth.loginType != 'ANONYMOUS'"
  }
}
```

The function also checks the injected UUID and private identity mapping.

### 5. Deploy the updated function

```bash
cd cloudbase
tcb fn code update progress-api
tcb fn detail progress-api
```

Wait for `Active`. Use `tcb fn deploy progress-api` for an initial deployment.
The site calls the function through the SDK and does not require an HTTP
gateway. The CloudBase deployment is independent of GitHub Pages publication.

## Function routes

The browser sends the existing HTTP-like route shape inside an authenticated
`callFunction` event. All routes require a mapped CloudBase user.

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/progress/auth/me` | Resolve the account or enroll a verified email |
| GET | `/api/progress` | List projects with members, entries, and plans |
| POST | `/api/progress` | Create a project |
| POST | `/api/progress/entries` | Add a progress entry |
| PATCH | `/api/progress/entries/:id` | Edit an entry |
| DELETE | `/api/progress/entries/:id` | Delete an entry |
| POST | `/api/progress/plans` | Add a todo plan with a deadline |
| PATCH | `/api/progress/plans/:id` | Complete or reopen a plan |
| DELETE | `/api/progress/plans/:id` | Delete a plan |
| PATCH | `/api/progress/projects/:id/status` | Change status |
| PATCH | `/api/progress/projects/:id/name` | Rename a project |
| PATCH | `/api/progress/projects/:id` | End a project |
| DELETE | `/api/progress/projects/:id` | Delete project and children |
| POST | `/api/progress/projects/:id/members` | Invite a member |
| DELETE | `/api/progress/projects/:id/members/:memberId` | Remove a member |

Mutation bodies no longer contain the acting `memberId`. The function derives
it exclusively from verified CloudBase identity.

## Data model

**`member_identities`** stores `member_id`, `email`, `email_auth_uid`, optional
legacy `phone_e164` and `auth_uid`, and timestamps `created_at` and `updated_at`.

**`projects`**: `id`, `name`, `status`, `start_date`, `end_date`, `created_by`,
`created_at`, `updated_at`. `created_by` is immutable audit metadata; it does
not confer membership or access after the creator leaves a project.

**`project_members`**: `project_id`, `member_id`, `added_by`, `created_at`.
These rows are authoritative for project membership and editing access.

**`progress_entries`**: `id`, `project_id`, `author_id`, `start_date`,
`end_date`, `note`, `created_at`, optional `updated_at`.

**`project_plans`**: `id`, `project_id`, `author_id`, `deadline`, `text`,
`completed`, `completed_at`, `created_at`, optional `updated_at`.

The lab leader (`LEADER_ID`, default `xia-fang`) is auto-added to each project
and cannot be removed.

## Verification

After console setup and deployment:

1. Open `/progress/` in a private browser window.
2. Use a registered email address you control and request a code.
3. Sign in and confirm the toolbar shows the automatically matched member and
   the **退出** action. Verify that prior projects and entries appear.
4. Refresh to check session restoration. Sign out and sign in with the same
   address again. Verify that the member ID and history stay the same.
5. In a test environment, confirm that an unlisted address cannot access the
   board and that existing phone sessions still resolve. Check that authorized
   project edits and plan changes persist after refresh.

## Operational notes

- CloudBase Auth persists Web login locally for up to 30 days until sign-out.
- Failed writes are not applied to the local cache. If CloudBase is unavailable,
  cached board data is displayed read-only.
- Project/member/entry/plan listing loads up to 1000 documents per collection.
- The old HTTP gateway and Cloudflare Worker are no longer part of the active
  authenticated browser path.
