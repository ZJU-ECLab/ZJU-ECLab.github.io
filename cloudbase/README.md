# cloudbase/

Tencent CloudBase (腾讯云开发) backend and authenticated member resolver for the
`/progress/` board. It replaces the retired Cloudflare Worker + D1 backend.

- `functions/progress-api/` — the authenticated cloud function, called through
  the CloudBase Web SDK.
- `cloudbaserc.json` — CloudBase CLI config. Check `envId` before deploying.
- `sync_emails.py` — preview and add email addresses to the private roster.

Full setup, deployment, data model, and limitations: see
[`../docs/progress-page.md`](../docs/progress-page.md).

Enable **身份认证 → 登录方式 → 邮箱验证码** and require non-anonymous
function calls. Set all five collections, including `member_identities`, to
`ADMINONLY`.

From the repository root, with the CloudBase CLI on your path, preview the
roster changes and check the member IDs before applying them.

```bash
tcb login
nix develop --command python3 cloudbase/sync_emails.py
nix develop --command python3 cloudbase/sync_emails.py --apply
cd cloudbase
tcb fn code update progress-api
```

Use `tcb fn deploy progress-api` for the first deployment in a new environment.
The website is published separately through GitHub Pages.
