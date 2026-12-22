# Repository instructions

## Stack

- Keep the zero-dependency stack. Use Node.js 20 or later for `server.mjs` and vanilla HTML, CSS, and ES modules in `public/`. Keep npm dependencies and Tailwind out of the project.

## Security and compatibility

- Keep security headers and a strict CSP free of `'unsafe-inline'`. Preserve CSRF checks for `Origin` and `Sec-Fetch-Site`, the `HOST=127.0.0.1` default, traversal, dotfile, and symlink blocks, access-token handling, rate limits, and the daily cap.
- Keep `ALLOWED_MCP_TOOLS` read-only. Preserve `<shamela_source_data>` tagging and the `safeShamelaUrl` and `sanitizeErrorText` helpers.
- Preserve the shared helpers `SHAMELA_CATEGORIES`, `DIACRITICS_RE`, `LEADING_STOP_WORDS`, `stripDiacriticsAndSyntax`, `normalizeArabicLoose`, `getSmallTalkReply`, `classifyAndPlanQuery`, `normalizeFindResponse`, `parseCitationMarkdown`, `verifyCitationsInText`, `callShamelaTool`, and `parseMcpToolError`.
- Treat `.env` and API keys as off-limits for reads, edits, output, and commits.

## UI and Arabic copy

- Keep the strict two-color monochrome palette of black ink (`#151412`) and warm cream linen-textured paper (`#F4EFE3`), with the inverted dark theme, unified under `Scheherazade New`. Keep the interface text-only with zero images, logos, favicons, SVGs, colored accents, Unicode icon glyphs (such as `✓`, `●`, `▾`, and `↗`), or inline `style=` attributes. Bump both asset `?v=` values in `public/index.html` after any change to CSS or JavaScript.
- Review every edited Arabic sentence for dangling links and obsolete mode labels. Remove dead branches and clear duplicate error bubbles when opening a modal. Preserve editor-footnote labels such as `حاشية المحقق` and `حواشي المحققين`.
- Preserve backward compatibility with sessions and preferences saved under `shamela_quiet_sessions_v1` and `shamela_quiet_prefs_v1`.

## Verification and Git

- Run `node --check server.mjs`, `node --check public/app.js`, `npm test`, and `git diff --check`. Scan the staged diff for secrets before committing and keep any matches out of the output.
- Report verification gaps, including when an unavailable LLM API key prevents live verification. Preserve sections 1–8 of `PROJECT_LOG.md` when adding entries.
- Use the repository-local Git identity `Hxhamad <255272518+Hxhamad@users.noreply.github.com>`. Push to the feature branch backing the PR. Push to `main` only on explicit request.
