// dsh-github-repos — client half.
//
// Adds a GitHub button to the composer's left action slot (conversation.input.left).
// Clicking it opens a panel (rendered into document.body through a portal, anchored
// above the button):
//   • signed-out: "使用浏览器登录 GitHub" (OAuth Device Flow: host requests a device code,
//     the browser opens GitHub's verification page, host polls for the access token and
//     stores it in ctx.credentials under github-repos/pat) — or paste a PAT instead
//   • signed-in:  your repositories (GET /user/repos, newest first, filterable)
//   • click a repo: host runs `git clone` into the clone directory; the client then
//     registers the directory as a Workspace (ctx.workspaces.create), mints a fresh
//     Session in it (ctx.sessions.create({ workspaceId })) and opens that session
//     (ctx.uiWorkspace.openSession) so the repo is immediately editable.

window.__ModuleLoader__.load({
	id: "dsh-github-repos",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");
		const reactDom = require("react-dom");
		const h = react.createElement;

		const CHANNEL = "/github-repos";
		const inject = ["connection", "slots", "workspaces", "sessions", "uiWorkspace"];

		const T = {
			text: "var(--dsw-alias-label-primary, inherit)",
			muted: "var(--dsw-alias-label-secondary, #8b8b93)",
			border: "var(--dsw-alias-border-primary, rgba(148, 163, 184, .28))",
			danger: "var(--dsw-alias-label-danger, #ef4444)",
			accent: "var(--dsw-alias-brand-primary, #3b82f6)",
			hover: "var(--dsw-alias-bg-hover, rgba(148, 163, 184, .12))",
			field: "var(--dsw-alias-bg-input, rgba(148, 163, 184, .10))",
		};

		function messageOf(reason) {
			if (reason && typeof reason === "object" && typeof reason.message === "string") return reason.message;
			return String(reason);
		}

		function panelBackground() {
			if (typeof document !== "undefined") {
				const bg = getComputedStyle(document.body).backgroundColor;
				if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return bg;
			}
			return "var(--dsw-alias-bg-elevated, #1c1c20)";
		}

		const GitHubIcon = (props) =>
			h(
				"svg",
				{ width: props.size || 16, height: props.size || 16, viewBox: "0 0 16 16", fill: "currentColor", "aria-hidden": true },
				h("path", {
					fillRule: "evenodd",
					d:
						"M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z",
				}),
			);

		// ---------------------------------------------------------------- button

		function GithubComposerButton(props) {
			const { rpc, openRepo } = props;
			const [open, setOpen] = react.useState(false);
			const [anchor, setAnchor] = react.useState(null);
			const btnRef = react.useRef(null);

			const measure = react.useCallback(() => {
				const el = btnRef.current;
				if (!el) return;
				const r = el.getBoundingClientRect();
				const W = 384;
				const left = Math.max(8, Math.min(r.left, window.innerWidth - W - 8));
				const bottom = Math.max(8, window.innerHeight - r.top + 8);
				const maxHeight = Math.max(220, Math.min(520, r.top - 20));
				setAnchor((prev) => {
					if (prev && prev.left === left && prev.bottom === bottom && prev.maxHeight === maxHeight) return prev;
					return { left, bottom, maxHeight };
				});
			}, []);

			react.useEffect(() => {
				if (!open) return undefined;
				measure();
				window.addEventListener("resize", measure);
				return () => window.removeEventListener("resize", measure);
			}, [open, measure]);

			const close = react.useCallback(() => setOpen(false), []);

			const button = h(
				"button",
				{
					ref: btnRef,
					type: "button",
					title: "从 GitHub 克隆仓库并打开",
					"aria-label": "从 GitHub 克隆仓库并打开",
					"aria-expanded": open,
					onClick: () => setOpen((v) => !v),
					style: {
						display: "grid",
						placeItems: "center",
						flex: "0 0 auto",
						width: 28,
						height: 28,
						padding: 0,
						marginLeft: -25,
						border: "none",
						borderRadius: 999,
						background: open ? "var(--dsw-alias-bg-active, rgba(255, 255, 255, .16))" : "var(--dsw-specific-selector, rgba(255, 255, 255, .08))",
						color: "var(--dsw-alias-label-primary, inherit)",
						cursor: "pointer",
					},
				},
				h(GitHubIcon, { size: 16 }),
			);

			if (!open || !anchor) return h("div", { style: { position: "relative", display: "inline-flex" } }, button);

			return h(
				react.Fragment,
				null,
				h("div", { style: { position: "relative", display: "inline-flex" } }, button),
				reactDom.createPortal(
					h(GithubPanel, { rpc, openRepo, anchor, onClose: close, excludeRef: btnRef }),
					document.body,
				),
			);
		}

		// ---------------------------------------------------------------- helpers

		const chipStyle = {
			display: "inline-flex",
			alignItems: "center",
			padding: "0 6px",
			height: 18,
			borderRadius: 999,
			fontSize: 10.5,
			lineHeight: "18px",
			border: `1px solid ${T.border}`,
			color: T.muted,
			whiteSpace: "nowrap",
			flex: "0 0 auto",
		};

		const primaryButton = (disabled) => ({
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "center",
			gap: 6,
			minHeight: 32,
			padding: "0 12px",
			borderRadius: 8,
			border: "1px solid transparent",
			background: T.accent,
			color: "#fff",
			fontSize: 12.5,
			fontWeight: 600,
			cursor: disabled ? "default" : "pointer",
			opacity: disabled ? 0.55 : 1,
		});

		const ghostButton = (disabled) => ({
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "center",
			gap: 4,
			minHeight: 26,
			padding: "0 8px",
			borderRadius: 7,
			border: `1px solid ${T.border}`,
			background: "transparent",
			color: T.text,
			fontSize: 12,
			cursor: disabled ? "default" : "pointer",
			opacity: disabled ? 0.55 : 1,
		});

		function relativeTime(iso) {
			const t = Date.parse(iso);
			if (!Number.isFinite(t)) return "";
			const diff = Math.max(0, Date.now() - t);
			const day = 86400000;
			if (diff < day) return "今天";
			if (diff < 2 * day) return "昨天";
			if (diff < 30 * day) return Math.floor(diff / day) + " 天前";
			if (diff < 365 * day) return Math.floor(diff / (30 * day)) + " 个月前";
			return Math.floor(diff / (365 * day)) + " 年前";
		}

		// ---------------------------------------------------------------- panel

		function GithubPanel(props) {
			const { rpc, openRepo, anchor, onClose, excludeRef } = props;
			const panelRef = react.useRef(null);

			const [phase, setPhase] = react.useState("loading"); // loading | signedout | ready
			const [user, setUser] = react.useState(null);
			const [repos, setRepos] = react.useState([]);
			const [page, setPage] = react.useState(1);
			const [hasMore, setHasMore] = react.useState(false);
			const [token, setToken] = react.useState("");
			const [query, setQuery] = react.useState("");
			const [busy, setBusy] = react.useState(false);
			const [error, setError] = react.useState(null);
			const [cloning, setCloning] = react.useState(null);
			const [showToken, setShowToken] = react.useState(false);
			const [device, setDevice] = react.useState(null); // { userCode, verificationUri, expiresIn, interval } while waiting for browser authorization
			const [pasteMode, setPasteMode] = react.useState(false);
			const [copied, setCopied] = react.useState(false);

			// Outside-click + Escape dismissal.
			react.useEffect(() => {
				const onDown = (event) => {
					const p = panelRef.current;
					if (p && event.target instanceof Node && p.contains(event.target)) return;
					const b = excludeRef && excludeRef.current;
					if (b && event.target instanceof Node && b.contains(event.target)) return;
					onClose();
				};
				const onKey = (event) => {
					if (event.key === "Escape") onClose();
				};
				document.addEventListener("pointerdown", onDown, true);
				document.addEventListener("keydown", onKey);
				return () => {
					document.removeEventListener("pointerdown", onDown, true);
					document.removeEventListener("keydown", onKey);
				};
			}, [onClose, excludeRef]);

			const loadRepos = react.useCallback(
				async (nextPage) => {
					setBusy(true);
					setError(null);
					try {
						const res = await rpc("list-repos", { page: nextPage, perPage: 100 });
						setRepos((prev) => (nextPage === 1 ? res.repos : prev.concat(res.repos)));
						setPage(res.page);
						setHasMore(Boolean(res.hasMore));
					} catch (reason) {
						const e = reason instanceof Error ? reason : new Error(messageOf(reason));
						if (e.code === "bad-credentials" || e.code === "no-token") {
							setPhase("signedout");
							setUser(null);
							setError(e.code === "bad-credentials" ? "令牌已失效，请重新绑定。" : null);
						} else {
							setError(messageOf(e));
						}
					} finally {
						setBusy(false);
					}
				},
				[rpc],
			);

			const refreshStatus = react.useCallback(async () => {
				setPhase("loading");
				setError(null);
				try {
					const st = await rpc("status");
					if (st.authenticated) {
						setUser(st.user);
						setPhase("ready");
						await loadRepos(1);
					} else {
						setPhase("signedout");
						setUser(null);
						if (st.invalid) setError("已保存的令牌已失效，请重新绑定。");
						else if (st.error) setError("无法验证已保存的令牌：" + st.error);
					}
				} catch (reason) {
					setPhase("signedout");
					setError(messageOf(reason));
				}
			}, [rpc, loadRepos]);

			react.useEffect(() => {
				refreshStatus();
			}, [refreshStatus]);

			// ---- browser login (GitHub OAuth Device Flow)
			const DSH_DEVICE_URL = "https://github.com/login/device";

			const startBrowserLogin = async () => {
				if (busy) return;
				setBusy(true);
				setError(null);
				setCopied(false);
				setPasteMode(false);
				try {
					const st = await rpc("device-start");
					try {
						window.open(st.verificationUri || DSH_DEVICE_URL, "_blank", "noopener,noreferrer");
					} catch {
						/* popup blocked — the panel still shows the code + link to open it manually */
					}
					setDevice({
						userCode: st.userCode,
						verificationUri: st.verificationUri || DSH_DEVICE_URL,
						expiresIn: st.expiresIn,
						interval: st.interval || 5,
					});
				} catch (reason) {
					const e = reason instanceof Error ? reason : new Error(messageOf(reason));
					if (e.code === "oauth-unavailable") setPasteMode(true);
					setError(messageOf(e));
				} finally {
					setBusy(false);
				}
			};

			// Poll the host until the browser authorization completes (or the code expires).
			react.useEffect(() => {
				if (!device) return undefined;
				let cancelled = false;
				let timer = null;
				const tick = async () => {
					if (cancelled) return;
					try {
						const res = await rpc("device-poll", {});
						if (cancelled) return;
						if (res.status === "done") {
							setDevice(null);
							setUser(res.user);
							setToken("");
							setQuery("");
							setPhase("ready");
							loadRepos(1);
							return;
						}
						const wait = Math.max(2, Math.min(60, Number(res.interval) || device.interval || 5));
						timer = window.setTimeout(tick, wait * 1000);
					} catch (reason) {
						if (cancelled) return;
						setDevice(null);
						setError(messageOf(reason));
					}
				};
				timer = window.setTimeout(tick, Math.max(2, Number(device.interval) || 5) * 1000);
				return () => {
					cancelled = true;
					if (timer !== null) window.clearTimeout(timer);
				};
			}, [device, rpc, loadRepos]);

			const copyUserCode = async () => {
				if (!device) return;
				try {
					await navigator.clipboard.writeText(device.userCode);
					setCopied(true);
					window.setTimeout(() => setCopied(false), 1500);
				} catch {
					/* clipboard unavailable */
				}
			};

			const submitToken = async (event) => {
				if (event && typeof event.preventDefault === "function") event.preventDefault();
				if (busy) return;
				setBusy(true);
				setError(null);
				try {
					const st = await rpc("set-token", { token });
					setUser(st.user);
					setToken("");
					setQuery("");
					setPhase("ready");
					await loadRepos(1);
				} catch (reason) {
					setError(messageOf(reason));
				} finally {
					setBusy(false);
				}
			};

			const signOut = async () => {
				if (busy) return;
				setBusy(true);
				setError(null);
				try {
					await rpc("sign-out", {});
					setUser(null);
					setRepos([]);
					setHasMore(false);
					setDevice(null);
					setPasteMode(false);
					setPhase("signedout");
				} catch (reason) {
					setError(messageOf(reason));
				} finally {
					setBusy(false);
				}
			};

			const cloneAndOpen = async (repo) => {
				if (cloning) return;
				setCloning(repo.fullName);
				setError(null);
				try {
					const res = await rpc("clone", { fullName: repo.fullName });
					try {
						await openRepo(res.path);
					} catch (reason) {
						setError(`仓库已克隆到 ${res.path}，但打开新会话失败：${messageOf(reason)}`);
						setCloning(null);
						return;
					}
					onClose();
				} catch (reason) {
					setError(messageOf(reason));
					setCloning(null);
				}
			};

			const filtered = react.useMemo(() => {
				const q = query.trim().toLowerCase();
				if (!q) return repos;
				return repos.filter(
					(r) =>
						r.fullName.toLowerCase().includes(q) ||
						r.description.toLowerCase().includes(q) ||
						r.language.toLowerCase().includes(q),
				);
			}, [repos, query]);

			// ---------------------------------------------------------- render

			const header = h(
				"header",
				{ style: { display: "flex", alignItems: "center", gap: 8, paddingBottom: 6, borderBottom: `1px solid ${T.border}` } },
				h(GitHubIcon, { size: 15 }),
				h("strong", { style: { fontSize: 13, fontWeight: 600, flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "GitHub 仓库"),
				user
					? h(
							"span",
							{ style: { display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: T.muted, minWidth: 0 } },
							user.avatarUrl ? h("img", { src: user.avatarUrl, alt: "", width: 18, height: 18, style: { borderRadius: "50%", flex: "0 0 auto" } }) : null,
							h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 130 } }, "@" + user.login),
						)
					: null,
				h(
					"button",
					{ type: "button", onClick: onClose, "aria-label": "关闭", title: "关闭", style: { ...ghostButton(false), minWidth: 26, padding: "0 6px" } },
					"✕",
				),
			);

			let body = null;

			if (phase === "loading") {
				body = h("div", { style: { padding: "22px 0", textAlign: "center", color: T.muted, fontSize: 12.5 } }, "正在读取 GitHub 状态…");
			} else if (phase === "signedout") {
				const deviceWaiting = Boolean(device);
				const linkStyle = { color: T.accent, textDecoration: "underline", cursor: "pointer" };
				body = h(
					"div",
					{ style: { display: "grid", gap: 10, paddingTop: 4 } },
					// ---- primary: browser login (OAuth Device Flow)
					h(
						"div",
						{ style: { display: "grid", gap: 8 } },
						h("div", { style: { fontSize: 12, color: T.muted, lineHeight: 1.6 } }, "点击后会在默认浏览器里打开 GitHub 授权页，授权完成后自动完成绑定，仓库列表随即出现。"),
						h(
							"button",
							{
								type: "button",
								disabled: busy || deviceWaiting,
								onClick: startBrowserLogin,
								style: { ...primaryButton(busy || deviceWaiting), width: "100%", minHeight: 34 },
							},
							busy ? "正在打开 GitHub…" : deviceWaiting ? "等待浏览器授权…" : "使用浏览器登录 GitHub",
						),
					),
					deviceWaiting
						? h(
								"div",
								{
									style: {
										display: "grid",
										gap: 8,
										padding: "10px 10px",
										borderRadius: 9,
										border: `1px solid ${T.border}`,
										background: T.field,
									},
								},
								h("div", { style: { fontSize: 12, color: T.muted, lineHeight: 1.5 } }, "如果浏览器没有自动打开，请手动访问下面的地址，并输入一次性登录码："),
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
									h(
										"a",
										{
											href: device.verificationUri,
											target: "_blank",
											rel: "noopener noreferrer",
											style: { ...linkStyle, fontSize: 12.5, wordBreak: "break-all" },
										},
										device.verificationUri,
									),
								),
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: 8 } },
									h(
										"code",
										{
											style: {
												fontSize: 20,
												fontWeight: 700,
												letterSpacing: 2,
												padding: "6px 12px",
												borderRadius: 8,
												background: "rgba(148, 163, 184, .16)",
												color: T.text,
												userSelect: "all",
												fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
											},
										},
										device.userCode,
									),
									h("button", { type: "button", onClick: copyUserCode, style: ghostButton(false) }, copied ? "已复制" : "复制登录码"),
								),
								h("div", { style: { fontSize: 11.5, color: T.muted, lineHeight: 1.5 } }, "授权完成后这个面板会自动切换到仓库列表。登录码约 15 分钟内有效。"),
							)
						: null,
					// ---- fallback: paste a PAT
					h(
						"div",
						{ style: { borderTop: `1px solid ${T.border}`, paddingTop: 8 } },
						h(
							"button",
							{
								type: "button",
								onClick: () => setPasteMode((v) => !v),
								style: { ...ghostButton(false), border: "none", padding: "0 2px", color: T.muted, fontSize: 12 },
							},
							pasteMode ? "▾ 改用手动粘贴令牌" : "▸ 改用手动粘贴 Personal Access Token",
						),
						pasteMode
							? h(
									"form",
									{ onSubmit: submitToken, style: { display: "grid", gap: 8, paddingTop: 6 } },
									h("div", { style: { fontSize: 12, color: T.muted, lineHeight: 1.6 } }, "粘贴一个带 ", h("code", null, "repo"), " 权限的 GitHub Personal Access Token（classic 或 fine-grained 均可）。令牌只保存在本机 DSH 凭据库中。"),
									h(
										"div",
										{ style: { display: "flex", gap: 6 } },
										h("input", {
											type: showToken ? "text" : "password",
											value: token,
											placeholder: "ghp_… 或 github_pat_…",
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (e) => setToken(e.target.value),
											style: {
												flex: "1 1 auto",
												minWidth: 0,
												height: 32,
												padding: "0 9px",
												borderRadius: 8,
												border: `1px solid ${T.border}`,
												background: T.field,
												color: T.text,
												fontSize: 12.5,
												fontFamily: "inherit",
												outline: "none",
											},
										}),
										h("button", { type: "submit", disabled: busy || token.trim().length === 0, style: primaryButton(busy || token.trim().length === 0) }, busy ? "验证中…" : "绑定"),
									),
									h(
										"label",
										{ style: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: T.muted, cursor: "pointer" } },
										h("input", { type: "checkbox", checked: showToken, onChange: (e) => setShowToken(e.target.checked) }),
										"显示令牌",
									),
								)
							: null,
					),
				);
			} else {
				body = h(
					"div",
					{ style: { display: "grid", gap: 8, minHeight: 0, gridTemplateRows: "auto 1fr auto" } },
					h(
						"div",
						{ style: { display: "flex", gap: 6 } },
						h("input", {
							type: "text",
							value: query,
							placeholder: "筛选仓库（名称 / 描述 / 语言）",
							spellCheck: false,
							onChange: (e) => setQuery(e.target.value),
							style: {
								flex: "1 1 auto",
								minWidth: 0,
								height: 30,
								padding: "0 9px",
								borderRadius: 8,
								border: `1px solid ${T.border}`,
								background: T.field,
								color: T.text,
								fontSize: 12.5,
								fontFamily: "inherit",
								outline: "none",
							},
						}),
						h("button", { type: "button", disabled: busy, onClick: () => loadRepos(1), style: ghostButton(busy), title: "刷新仓库列表" }, busy ? "…" : "刷新"),
					),
					h(
						"div",
						{ style: { overflowY: "auto", minHeight: 80, maxHeight: 320, margin: "0 -6px", padding: "0 6px", display: "grid", gap: 2, alignContent: "start" } },
						filtered.length === 0
							? h("div", { style: { padding: "20px 0", textAlign: "center", color: T.muted, fontSize: 12.5 } }, busy ? "正在加载仓库…" : query ? "没有匹配的仓库" : "没有找到仓库")
							: filtered.map((repo) => {
									const isCloning = cloning === repo.fullName;
									const disabled = Boolean(cloning);
									return h(
										"button",
										{
											key: repo.id,
											type: "button",
											disabled: disabled,
											title: repo.description || repo.fullName,
											onClick: () => cloneAndOpen(repo),
											style: {
												display: "grid",
												gap: 3,
												width: "100%",
												textAlign: "left",
												padding: "7px 8px",
												borderRadius: 8,
												border: "1px solid transparent",
												background: isCloning ? T.hover : "transparent",
												color: T.text,
												cursor: disabled ? "default" : "pointer",
												opacity: disabled && !isCloning ? 0.55 : 1,
												fontFamily: "inherit",
											},
											onMouseEnter: (e) => {
												if (!disabled) e.currentTarget.style.background = T.hover;
											},
											onMouseLeave: (e) => {
												if (!isCloning) e.currentTarget.style.background = "transparent";
											},
										},
										h(
											"span",
											{ style: { display: "flex", alignItems: "center", gap: 6, minWidth: 0 } },
											h("span", { style: { fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: "0 1 auto" } }, repo.fullName),
											repo.private ? h("span", { style: chipStyle }, "私有") : null,
											repo.archived ? h("span", { style: chipStyle }, "已归档") : null,
											isCloning ? h("span", { style: { marginLeft: "auto", fontSize: 11.5, color: T.muted, flex: "0 0 auto" } }, "克隆中…") : null,
										),
										repo.description
											? h("span", { style: { fontSize: 12, color: T.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, repo.description)
											: null,
										h(
											"span",
											{ style: { display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, color: T.muted } },
											repo.language ? h("span", null, repo.language) : null,
											repo.stars > 0 ? h("span", null, "★ " + repo.stars) : null,
											repo.updatedAt ? h("span", null, relativeTime(repo.updatedAt) + "更新") : null,
											isCloning ? null : h("span", { style: { marginLeft: "auto" } }, "克隆并打开 →"),
										),
									);
								}),
					),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 8, paddingTop: 6, borderTop: `1px solid ${T.border}`, fontSize: 11.5, color: T.muted } },
						h("span", { style: { flex: "1 1 auto", minWidth: 0 } }, `${filtered.length}${filtered.length !== repos.length ? " / " + repos.length : ""} 个仓库`),
						hasMore
							? h("button", { type: "button", disabled: busy, onClick: () => loadRepos(page + 1), style: ghostButton(busy) }, busy ? "加载中…" : "加载更多")
							: null,
						h("button", { type: "button", disabled: busy || Boolean(cloning), onClick: signOut, style: ghostButton(busy || Boolean(cloning)) }, "解绑"),
					),
				);
			}

			return h(
				"section",
				{
					ref: panelRef,
					role: "dialog",
					"aria-label": "GitHub 仓库",
					style: {
						position: "fixed",
						zIndex: 2147483000,
						left: anchor.left,
						bottom: anchor.bottom,
						width: 384,
						maxWidth: "calc(100vw - 16px)",
						maxHeight: anchor.maxHeight,
						display: "flex",
						flexDirection: "column",
						gap: 8,
						padding: 12,
						border: `1px solid ${T.border}`,
						borderRadius: 12,
						background: panelBackground(),
						color: T.text,
						boxShadow: "0 16px 40px rgba(0, 0, 0, .4)",
						overflow: "hidden",
						boxSizing: "border-box",
						fontSize: 13,
					},
				},
				header,
				error
					? h(
							"div",
							{
								role: "alert",
								style: {
									display: "flex",
									gap: 6,
									alignItems: "flex-start",
									padding: "7px 9px",
									borderRadius: 7,
									fontSize: 12,
									lineHeight: 1.5,
									color: T.danger,
									background: "rgba(220, 38, 38, .08)",
									wordBreak: "break-word",
								},
							},
							h("span", { style: { flex: "1 1 auto", minWidth: 0 } }, error),
						)
					: null,
				h("div", { style: { minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" } }, body),
			);
		}

		// ---------------------------------------------------------------- apply

		function apply(ctx) {
			const connection = ctx.connection;

			const rpc = async (endpoint, payload = {}) => {
				const result = await connection.rpc.call(CHANNEL, endpoint, payload);
				if (!result || !result.ok) {
					const info = (result && result.error) || {};
					const error = new Error(typeof info.message === "string" ? info.message : "GitHub 操作失败");
					error.code = info.code || "rpc-failed";
					throw error;
				}
				return result.value;
			};

			const service = (name) => {
				try {
					const fromCtx = typeof ctx.get === "function" ? ctx.get(name) : undefined;
					if (fromCtx) return fromCtx;
				} catch {
					/* fall through to the named property */
				}
				return ctx[name];
			};

			const openRepo = async (path) => {
				const workspaces = service("workspaces");
				if (!workspaces || typeof workspaces.create !== "function") throw new Error("workspaces 服务不可用");
				const workspace = await workspaces.create({ path });
				if (!workspace || !workspace.workspaceId) throw new Error("workspace 注册没有返回 workspaceId");

				// Open a brand-new session in the freshly registered workspace.
				// sessions.create without sessionId mints a fresh Session on the host and
				// attaches it to the workspace; uiWorkspace.openSession then makes it the
				// main view (opening the session stays on the normal editing path).
				const sessions = service("sessions");
				if (sessions && typeof sessions.create === "function" && typeof ctx.uiWorkspace.openSession === "function") {
					try {
						const sessionId = await sessions.create({ workspaceId: workspace.workspaceId });
						if (sessionId) {
							ctx.uiWorkspace.openSession(sessionId);
							return { ...workspace, sessionId };
						}
					} catch (reason) {
						// fall back to the workspace's blank session below
						console.warn("[dsh-github-repos] 新会话创建失败，改为打开空白会话:", reason);
					}
				}
				await ctx.uiWorkspace.openWorkspace(workspace.workspaceId);
				return workspace;
			};

			ctx.slots.inject("conversation.input.left", () =>
				ctx.slots.register(
					{
						name: "conversation.input.left",
						id: "github-repos",
						order: 12,
						inject: () => ({ rpc, openRepo }),
					},
					GithubComposerButton,
				),
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.__internals = { T, chipStyle, relativeTime };
		return module.exports;
	},
});
