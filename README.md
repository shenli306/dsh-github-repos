# dsh-github-repos

A DeepSeek Harness bundle that puts a GitHub button in the composer's left action slot
(`conversation.input.left`).

## Install

```sh
dsh plugin --profile <profile> add dsh-github-repos
# or the prebuilt tarball attached to the GitHub release:
dsh plugin --profile <profile> add https://github.com/shenli306/dsh-github-repos/releases/download/v0.1.0/dsh-github-repos-0.1.0.tgz
```

Source: <https://github.com/shenli306/dsh-github-repos>

## Flow

1. Click the GitHub icon next to the composer.
2. Sign in with GitHub — two ways:
   - **Browser login (default).** The panel calls `device-start`; the host requests a device
     code from GitHub (`POST /login/device/code`, OAuth Device Flow, public GitHub CLI client
     id, no client secret) and returns only the short `userCode` + `verificationUri`. The
     browser opens `https://github.com/login/device`, the panel shows the code (copy button),
     and polls `device-poll` until GitHub hands back an access token. The host verifies it
     against `GET /user`, stores it in DSH's credential store under `github-repos/pat`
     (`{ kind: 'api-key', key: <token> }`), and the panel switches to the repo list. The
     `device_code` and the access token never reach the browser.
   - **Manual PAT (fallback, collapsed behind "改用手动粘贴 Personal Access Token").** Paste
     a classic `repo` token or fine-grained token (*Repository metadata: read* + *Contents:
     read*); same `/user` verification + storage. Shown automatically if GitHub reports the
     device flow unavailable.
3. The panel lists the account's repositories (`GET /user/repos`, paginated, filterable).
4. Clicking a repository runs `git clone` on the host into
   `<DSH_HOME>/github-repos/<owner>/<repo>` (or `config.cloneDir`), then the client calls
   `ctx.workspaces.create({ path })`, mints a **fresh Session** for that workspace with
   `ctx.sessions.create({ workspaceId })` and opens it via
   `ctx.uiWorkspace.openSession(sessionId)` — the repo is registered as a Workspace and a
   new conversation in it is opened for editing. If minting the session fails, it falls
   back to `ctx.uiWorkspace.openWorkspace(workspaceId)` (the workspace's blank session).

If the directory already is a git clone, the host returns it as-is (no re-clone); a
non-empty non-git directory is refused.

## Host RPC

`ctx.connection.rpc.handle('/github-repos', handler)` — endpoints:

| endpoint | payload | value |
|---|---|---|
| `status` | `{}` | `{ authenticated, tokenStored, user?, invalid?, error?, cloneDir }` |
| `set-token` | `{ token }` | same as `status` after verifying + storing |
| `device-start` | `{}` | `{ userCode, verificationUri, expiresIn, interval }` (starts an OAuth Device Flow on the host) |
| `device-poll` | `{}` | `{ status: 'pending', interval }` → keep polling; `{ status: 'done', authenticated, tokenStored, user, cloneDir, tokenType }` → token verified + stored |
| `sign-out` | `{}` | `{ tokenStored: false }` (also drops the pending device flow) |
| `list-repos` | `{ page?, perPage? }` | `{ repos: [...], page, hasMore }` |
| `clone` | `{ fullName: 'owner/repo' }` | `{ path, fullName, owner, name, existed }` |

Every response is `{ ok: true, value }` or `{ ok: false, error: { code, message } }`.

The PAT is passed to `git` only through the process environment
(`GIT_CONFIG_COUNT` / `http.https://github.com/.extraheader`), so it is never written into
`.git/config` nor shown in the process command line.

## Config (`cordis.patch.yml`)

```yaml
- insert:
    - id: github-repos
      name: dsh-github-repos
      config:
        cloneDir: ''   # '' → <DSH_HOME>/github-repos/<owner>/<repo>
        depth: 0       # >0 → git clone --depth N
```

Environment: `DSH_GIT_PATH` overrides the `git` executable. `config.oauthClientId` overrides
the built-in public GitHub CLI client id used for Device Flow (default
`178c6fc778ccc68e1d6a`, no client secret required).

Device Flow error codes surfaced to the panel: `oauth-unavailable` (device flow disabled for
the client — the manual PAT form is revealed), `device-expired`, `device-denied`,
`no-device-flow`, `network`, `oauth-failed`.

## Uninstall

Remove the bundle (Plugins panel toggle or remove) — routes, slot and credential record
handling are disposed with `ctx.effect`. The saved token record stays in the credential
store until "解绑" is pressed in the panel.
