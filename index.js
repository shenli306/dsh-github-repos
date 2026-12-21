// dsh-github-repos — host half.
//
// Registers one RPC channel over ctx.connection.rpc.handle("/github-repos").
// Endpoints:
//   status        → { authenticated, tokenStored, user?, invalid?, error?, cloneDir }
//   set-token     → verify a PAT against GET /user, store it with ctx.credentials, return status
//   device-start  → begin GitHub OAuth Device Flow: POST /login/device/code → { userCode, verificationUri, expiresIn, interval }
//   device-poll   → poll POST /login/oauth/access_token: pending → { status: 'pending', interval? };
//                   access_token → verify /user, store with ctx.credentials → { status: 'done', authenticated, user, cloneDir }
//   sign-out      → delete the stored PAT record
//   list-repos    → GET /user/repos (page, perPage) → { repos, page, hasMore }
//   clone         → git clone the repo with the stored PAT injected through env config (never
//                   persisted into .git/config and never on the command line) → { path, ... }
//
// The PAT lives in the DSH credential store under the record key `github-repos/pat`
// as { kind: 'api-key', key: <token> }.
//
// Browser login uses GitHub's OAuth Device Flow with the public GitHub CLI client id
// (no client secret is required for device flow). The device_code never leaves this host;
// the browser only receives the short user_code + verification_uri to type in.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve as resolvePath, sep } from 'node:path'

export const name = 'dsh-github-repos'
export const inject = ['connection', 'credentials']

const CHANNEL = '/github-repos'
const CRED_KEY = 'github-repos/pat'
const API = 'https://api.github.com'
const USER_AGENT = 'dsh-github-repos'
// Public client id of the GitHub CLI app — device flow needs no client secret.
const OAUTH_CLIENT_ID = '178c6fc778ccc68e1d6a'
const OAUTH_BASE = 'https://github.com'
const OAUTH_SCOPES = 'repo read:user'
const execFileAsync = promisify(execFile)

export class GithubError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'GithubError'
    this.code = code
  }
}

const ok = (value) => ({ ok: true, value })
const fail = (code, message) => ({ ok: false, error: { code, message } })

// ------------------------------------------------------------------ helpers

function cloneRoot(config) {
  const configured = typeof config?.cloneDir === 'string' ? config.cloneDir.trim() : ''
  if (configured) return resolvePath(configured)
  const home = (process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
  return resolvePath(join(home, 'github-repos'))
}

function gitExecutable() {
  return (process.env.DSH_GIT_PATH || '').trim() || 'git'
}

function isSafeToken(token) {
  return typeof token === 'string' && token.length >= 16 && token.length <= 512 && /^[A-Za-z0-9_]+$/.test(token)
}

async function readToken(ctx) {
  let credentials
  try {
    credentials = ctx.get?.('credentials')
  } catch {
    credentials = undefined
  }
  if (!credentials || typeof credentials.readRecord !== 'function') return undefined
  const record = await credentials.readRecord(CRED_KEY)
  if (record && record.kind === 'api-key' && typeof record.key === 'string' && record.key.length > 0) return record.key
  return undefined
}

function credentialsOf(ctx) {
  let credentials
  try {
    credentials = ctx.get?.('credentials')
  } catch {
    credentials = undefined
  }
  if (!credentials) throw new GithubError('no-credentials', 'credentials 服务不可用，无法读写 GitHub 令牌')
  return credentials
}

async function ghFetch(token, pathOrUrl, { timeout = 20000 } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl
  let res
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeout),
    })
  } catch (cause) {
    const detail = cause?.name === 'TimeoutError' ? '请求超时' : String(cause?.message ?? cause)
    throw new GithubError('network', `无法连接 GitHub API：${detail}`)
  }
  if (res.status === 401) {
    throw new GithubError('bad-credentials', 'GitHub 令牌无效或已过期（401）')
  }
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining')
    if (remaining === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000
      const when = Number.isFinite(reset) && reset > 0 ? new Date(reset).toLocaleTimeString() : '稍后'
      throw new GithubError('rate-limit', `GitHub API 速率受限，将于 ${when} 重置`)
    }
    throw new GithubError('forbidden', `GitHub 拒绝了请求（${res.status}）`)
  }
  if (!res.ok) {
    let detail = ''
    try {
      const body = await res.json()
      detail = body && typeof body.message === 'string' ? body.message : ''
    } catch {}
    throw new GithubError('github-api', `GitHub API 错误 ${res.status}${detail ? `：${detail}` : ''}`)
  }
  return res
}

function userView(u) {
  return {
    login: String(u?.login ?? ''),
    name: typeof u?.name === 'string' && u.name.length > 0 ? u.name : null,
    avatarUrl: typeof u?.avatar_url === 'string' ? u.avatar_url : null,
  }
}

function repoView(r) {
  return {
    id: r.id,
    fullName: String(r.full_name ?? ''),
    owner: String(r.owner?.login ?? ''),
    name: String(r.name ?? ''),
    private: Boolean(r.private),
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
    description: typeof r.description === 'string' ? r.description : '',
    language: typeof r.language === 'string' ? r.language : '',
    stars: Number(r.stargazers_count ?? 0),
    defaultBranch: typeof r.default_branch === 'string' ? r.default_branch : 'main',
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : '',
    htmlUrl: typeof r.html_url === 'string' ? r.html_url : '',
  }
}

function compactMessage(raw) {
  const lines = String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(Cloning into|remote: (Enumerating|Counting|Compressing|Total|Receiving|Resolving)|Receiving objects|Resolving deltas)/i.test(line))
  const text = lines.join(' / ')
  return text.length > 500 ? text.slice(0, 500) + '…' : text || '未知错误'
}

async function pathExists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function isGitDir(target) {
  return await pathExists(join(target, '.git'))
}

// ------------------------------------------------------------------ endpoints

async function statusFor(ctx, config) {
  const cloneDir = cloneRoot(config)
  const token = await readToken(ctx)
  if (!token) return { authenticated: false, tokenStored: false, cloneDir }
  try {
    const res = await ghFetch(token, '/user')
    const user = await res.json()
    return { authenticated: true, tokenStored: true, user: userView(user), cloneDir }
  } catch (cause) {
    if (cause instanceof GithubError && cause.code === 'bad-credentials') {
      return { authenticated: false, tokenStored: true, invalid: true, cloneDir }
    }
    return {
      authenticated: false,
      tokenStored: true,
      error: cause instanceof Error ? cause.message : String(cause),
      cloneDir,
    }
  }
}

async function setToken(ctx, config, payload) {
  const raw = typeof payload?.token === 'string' ? payload.token : ''
  const token = raw.trim()
  if (token.length === 0) throw new GithubError('bad-token', '请粘贴 GitHub 令牌')
  if (!isSafeToken(token)) throw new GithubError('bad-token', '令牌格式不正确（应为一串不含空格的字母、数字或下划线）')

  const res = await ghFetch(token, '/user') // throws bad-credentials on 401, network on failure
  const user = await res.json()
  if (!user || typeof user.login !== 'string') throw new GithubError('github-api', 'GitHub /user 返回了意外的响应')

  const credentials = credentialsOf(ctx)
  await credentials.modifyRecord(CRED_KEY, async () => ({ kind: 'api-key', key: token }))

  return { authenticated: true, tokenStored: true, user: userView(user), cloneDir: cloneRoot(config) }
}

async function signOut(ctx) {
  deviceFlow = null
  let credentials
  try {
    credentials = ctx.get?.('credentials')
  } catch {
    credentials = undefined
  }
  if (credentials && typeof credentials.deleteRecord === 'function') {
    await credentials.deleteRecord(CRED_KEY)
  }
  return { tokenStored: false }
}

async function listRepos(ctx, payload) {
  const token = await readToken(ctx)
  if (!token) throw new GithubError('no-token', '还没有绑定 GitHub 令牌')

  const page = Math.max(1, Math.floor(Number(payload?.page) || 1))
  const perPage = Math.min(100, Math.max(10, Math.floor(Number(payload?.perPage) || 100)))
  const url = `/user/repos?per_page=${perPage}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`

  const res = await ghFetch(token, url)
  const list = await res.json()
  if (!Array.isArray(list)) throw new GithubError('github-api', 'GitHub /user/repos 返回了意外的响应')
  const link = res.headers.get('link') || ''
  return { repos: list.map(repoView), page, hasMore: /rel="next"/.test(link) }
}

const cloning = new Set()
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

async function cloneRepo(ctx, config, payload) {
  const fullName = typeof payload?.fullName === 'string' ? payload.fullName.trim() : ''
  const slash = fullName.indexOf('/')
  if (slash <= 0 || slash !== fullName.lastIndexOf('/')) throw new GithubError('bad-repo', '仓库名不合法（应为 owner/repo）')
  const owner = fullName.slice(0, slash)
  const repo = fullName.slice(slash + 1)
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo)) throw new GithubError('bad-repo', '仓库名不合法')
  if (repo === '.' || repo === '..' || repo.endsWith('.') || repo.endsWith('.git') || WINDOWS_RESERVED.test(repo)) {
    throw new GithubError('bad-repo', '仓库名不能用作本地目录名')
  }

  const root = cloneRoot(config)
  const target = resolvePath(root, owner, repo)
  if (!target.startsWith(root + sep)) throw new GithubError('bad-repo', '目标路径越界')

  const existed = await pathExists(target)
  if (existed) {
    if (await isGitDir(target)) {
      return { path: target, fullName, owner, name: repo, existed: true }
    }
    const entries = await readdir(target)
    if (entries.length > 0) {
      throw new GithubError('target-exists', `目标目录已存在且不是 git 仓库：${target}`)
    }
  }

  const lockKey = target.toLowerCase()
  if (cloning.has(lockKey)) throw new GithubError('busy', '这个仓库正在克隆中，请稍候')
  cloning.add(lockKey)

  try {
    await mkdir(join(root, owner), { recursive: true })
    const token = await readToken(ctx)

    const args = ['-c', 'credential.helper=', 'clone', '--quiet']
    const depth = Number.isFinite(Number(config?.depth)) ? Math.max(0, Math.floor(Number(config.depth))) : 0
    if (depth > 0) args.push('--depth', String(depth))
    args.push('--', `https://github.com/${owner}/${repo}.git`, target)

    const env = { ...process.env }
    delete env.GIT_ASKPASS
    delete env.SSH_ASKPASS
    env.GIT_TERMINAL_PROMPT = '0'
    if (token && isSafeToken(token)) {
      const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
      env.GIT_CONFIG_COUNT = '1'
      env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader'
      env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`
    }

    try {
      await execFileAsync(gitExecutable(), args, {
        env,
        timeout: 300000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      })
    } catch (cause) {
      if (!existed) {
        try {
          await rm(target, { recursive: true, force: true })
        } catch {}
      }
      if (cause && cause.code === 'ENOENT') {
        throw new GithubError('git-missing', '找不到 git 可执行文件，请安装 Git 或设置环境变量 DSH_GIT_PATH')
      }
      const stderr = compactMessage(String(cause?.stderr || cause?.message || cause))
      const authHint = /could not read Username|Authentication failed|terminal prompts disabled|Repository not found|Invalid username or token|403/i.test(stderr)
      if (!token && authHint) {
        throw new GithubError('clone-auth', `clone 失败：${stderr}。如果这是私有仓库，请先绑定 GitHub 令牌。`)
      }
      throw new GithubError('clone-failed', `git clone 失败：${stderr}`)
    }

    if (!(await isGitDir(target))) {
      throw new GithubError('clone-failed', `git clone 已结束，但 ${target} 里没有 .git 目录`)
    }
    return { path: target, fullName, owner, name: repo, existed: false }
  } finally {
    cloning.delete(lockKey)
  }
}

// ------------------------------------------------------- device-flow login

// Pending Device Flow, kept on the host only.
// { deviceCode, userCode, verificationUri, interval, expiresAt, clientId }
let deviceFlow = null

function oauthClientId(config) {
  const configured = typeof config?.oauthClientId === 'string' ? config.oauthClientId.trim() : ''
  return configured || OAUTH_CLIENT_ID
}

async function oauthPost(pathname, form, { timeout = 20000 } = {}) {
  let res
  try {
    res = await fetch(OAUTH_BASE + pathname, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (cause) {
    const detail = cause?.name === 'TimeoutError' ? '请求超时' : String(cause?.message ?? cause)
    throw new GithubError('network', `无法连接 GitHub：${detail}`)
  }
  let body = null
  try {
    body = await res.json()
  } catch {}
  if (!res.ok || !body || typeof body !== 'object') {
    const detail = body && typeof body.error_description === 'string' ? body.error_description : `HTTP ${res.status}`
    throw new GithubError('oauth-failed', `GitHub 登录服务返回错误：${detail}`)
  }
  return body
}

async function deviceStart(ctx, config) {
  const clientId = oauthClientId(config)
  const body = await oauthPost('/login/device/code', {
    client_id: clientId,
    scope: OAUTH_SCOPES,
  })
  if (typeof body.device_code !== 'string' || typeof body.user_code !== 'string' || typeof body.verification_uri !== 'string') {
    throw new GithubError('oauth-failed', 'GitHub 设备登录初始化失败：响应缺少 device_code / user_code')
  }
  const expiresIn = Number(body.expires_in) > 0 ? Math.floor(Number(body.expires_in)) : 900
  const interval = Number(body.interval) > 0 ? Math.floor(Number(body.interval)) : 5
  deviceFlow = {
    clientId,
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    interval,
    expiresAt: Date.now() + expiresIn * 1000,
  }
  return {
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    expiresIn,
    interval,
  }
}

async function storeVerifiedToken(ctx, config, token) {
  if (!isSafeToken(token)) throw new GithubError('bad-token', 'GitHub 返回的令牌格式不正确')
  const res = await ghFetch(token, '/user') // throws bad-credentials on 401, network on failure
  const user = await res.json()
  if (!user || typeof user.login !== 'string') throw new GithubError('github-api', 'GitHub /user 返回了意外的响应')
  const credentials = credentialsOf(ctx)
  await credentials.modifyRecord(CRED_KEY, async () => ({ kind: 'api-key', key: token }))
  return { authenticated: true, tokenStored: true, user: userView(user), cloneDir: cloneRoot(config) }
}

async function devicePoll(ctx, config) {
  const flow = deviceFlow
  if (!flow) throw new GithubError('no-device-flow', '还没有发起浏览器登录，请点击「使用浏览器登录 GitHub」')
  if (Date.now() > flow.expiresAt) {
    deviceFlow = null
    throw new GithubError('device-expired', '登录码已过期，请重新点击「使用浏览器登录 GitHub」')
  }
  const body = await oauthPost('/login/oauth/access_token', {
    client_id: flow.clientId,
    device_code: flow.deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  })
  if (typeof body.access_token === 'string' && body.access_token.length > 0) {
    deviceFlow = null
    const status = await storeVerifiedToken(ctx, config, body.access_token)
    return { status: 'done', ...status, tokenType: typeof body.token_type === 'string' ? body.token_type : 'bearer' }
  }
  const err = typeof body.error === 'string' ? body.error : ''
  if (err === 'authorization_pending') return { status: 'pending', interval: flow.interval }
  if (err === 'slow_down') {
    flow.interval = Math.min(60, flow.interval + 5)
    return { status: 'pending', interval: flow.interval }
  }
  deviceFlow = null
  if (err === 'expired_token') throw new GithubError('device-expired', '登录码已过期，请重新点击「使用浏览器登录 GitHub」')
  if (err === 'access_denied') throw new GithubError('device-denied', '你取消了 GitHub 授权')
  if (err === 'device_flow_disabled' || err === 'incorrect_client_credentials' || err === 'unsupported_grant_type') {
    throw new GithubError('oauth-unavailable', `GitHub 设备登录不可用（${err}）。请改为手动粘贴 Personal Access Token。`)
  }
  const detail = typeof body.error_description === 'string' ? body.error_description : err || '未知错误'
  throw new GithubError('oauth-failed', `GitHub 登录失败：${detail}`)
}

// ------------------------------------------------------------------ dispatch

async function dispatch(ctx, config, endpoint, payload) {
  switch (endpoint) {
    case 'status':
      return await statusFor(ctx, config)
    case 'set-token':
      return await setToken(ctx, config, payload)
    case 'device-start':
      return await deviceStart(ctx, config)
    case 'device-poll':
      return await devicePoll(ctx, config)
    case 'sign-out':
      return await signOut(ctx)
    case 'list-repos':
      return await listRepos(ctx, payload)
    case 'clone':
      return await cloneRepo(ctx, config, payload)
    default:
      throw new GithubError('unknown-endpoint', `未知的 RPC endpoint：${String(endpoint)}`)
  }
}

export function apply(ctx, config) {
  const cfg = {
    cloneDir: typeof config?.cloneDir === 'string' ? config.cloneDir : '',
    depth: Number.isFinite(Number(config?.depth)) ? Math.max(0, Math.floor(Number(config.depth))) : 0,
    oauthClientId: typeof config?.oauthClientId === 'string' ? config.oauthClientId : '',
  }

  const handle = async (endpoint, payload) => {
    try {
      const safePayload = payload && typeof payload === 'object' ? payload : {}
      return ok(await dispatch(ctx, cfg, String(endpoint ?? ''), safePayload))
    } catch (cause) {
      if (cause instanceof GithubError) return fail(cause.code, cause.message)
      console.warn('[dsh-github-repos] rpc failed:', cause)
      return fail('internal', `操作失败：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }

  ctx.effect(() => ctx.connection.rpc.handle(CHANNEL, handle), 'dsh-github-repos: rpc')
}

// Exported for tests.
export const __internals = { cloneRoot, isSafeToken, compactMessage, OWNER_RE, REPO_RE, OAUTH_CLIENT_ID, OAUTH_BASE }
