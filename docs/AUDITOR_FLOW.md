# GameVerse Auditor Flow (separate repo)

Developer-submitted source is audited in a **separate GitHub repo**,
`mehedi42x/GameVerse-Auditor`, never in the main `mehedi42x/Gameverse` repo.
The workflow downloads an untrusted archive and builds untrusted CMake/C++
code, so it must run somewhere with no production secrets and a
read-only token. The only secret in the auditor repo is
`AUDITOR_CALLBACK_SECRET`, and it is injected only into the final callback
step, after all untrusted code has finished running.

## Files

In the main repo these are **source only** — the workflow is deliberately
NOT in the main repo's `.github/workflows/`:

| Main repo (source) | Auditor repo (uploaded as) | Required? |
|---|---|---|
| `audit/workflows/audit-source.yml` | `.github/workflows/audit-source.yml` | yes |
| `audit/scripts/audit-source.py` | `audit/scripts/audit-source.py` (or `scripts/audit-source.py`) | yes |
| `audit/scripts/run-audit.py` + `audit/scripts/audit_lib.py` | same paths | optional — if present, used as the custom scanner; else built-in rules in `audit-source.py` run |
| `audit/yara/rules/gameverse.yar` | same path | optional — else a fallback ruleset is generated |
| `audit/tests/test_audit_source.py` | anywhere | optional (self-test) |

`audit-source.py` is Python 3.10+ **stdlib only** and self-contained, so
the auditor repo works with just the workflow + that one script.

## Setup (one time, manual)

1. Create repo `mehedi42x/GameVerse-Auditor` (private recommended).
2. Upload the files above at the stated paths.
3. Repo Settings → Secrets and variables → Actions: add
   `AUDITOR_CALLBACK_SECRET` with the same value the GameVerse backend
   expects in the `x-auditor-secret` header. Without it the callback is
   honestly skipped and the report is only a workflow artifact.
4. Keep the auditor repo free of any other secrets, deploy keys, or
   write-capable tokens. Do not add `pull_request_target` workflows.

## Trigger

The backend (or a human) dispatches the workflow:

```http
POST https://api.github.com/repos/mehedi42x/GameVerse-Auditor/actions/workflows/audit-source.yml/dispatches
{ "ref": "main",
  "inputs": { "source_url": "https://…/source.zip?sig=…",
              "job_id": "<gameverse audit job id>",
              "callback_url": "https://…/api/auditor/callback" } }
```

Inputs: `source_url` (required, https archive), `job_id` (required),
`callback_url` (optional; empty = artifact only). Inputs are passed to
steps via `env:`, never interpolated into shell, and URLs are never
echoed — signed-URL query strings are stripped before anything is logged
or written to a report.

## Pipeline

Job timeout 60 min, `permissions: contents: read`, checkout with
`persist-credentials: false`, one run per `job_id` (concurrency group,
no cancel-in-progress).

1. **Download + safe extract** (`audit-source.py download-extract`)
   - https only, including redirects; no embedded credentials.
   - 50 MB cap enforced while streaming (not just `Content-Length`).
   - zip/tar(.gz/.bz2/.xz) members are all validated **before** anything
     is extracted. Rejected: `..` traversal, absolute/drive paths,
     backslash paths, symlinks/hardlinks, device/fifo members, encrypted
     zip members, duplicate paths, executable extensions
     (exe/dll/so/dylib/apk/aab/ipa/sh/bat/cmd/ps1/com/msi/deb/rpm/elf/bin/
     jar/dex), executable or setuid/setgid permission bits, members
     > 50 MB, > 10,000 members, > 200 MB total extracted.
   - If anything is rejected, **nothing is extracted**, every rejection
     becomes a critical finding, and the verdict is `FAIL`.
2. **Install tools** — apt: cppcheck, clang-tidy, clamav (+freshclam),
   yara, cmake, ninja, build-essential. Pinned release binaries with
   checksum verification against the release checksums file: gitleaks
   8.24.3, osv-scanner 2.2.3, trivy 0.65.0. Pins live in the workflow env
   vars; review/update them regularly and verify on the first real run —
   if a pin or asset name is wrong, that install step fails visibly and
   the tool is recorded `skipped`, never passed.
3. **Scanners** — each step is `continue-on-error`, has its own timeout,
   and records `completed` / `skipped` / `failed` (+ exit code, version,
   reason) via `audit-source.py record-tool`. Exit codes that mean
   "findings" are accepted as completed (gitleaks 1, osv-scanner 1,
   clamav 1, run-audit.py 1, clang-tidy 1 = compile errors); osv-scanner
   128 = no dependency manifests → `skipped`. A missing binary is
   `skipped`, a crash/no-output is `failed`.
   - custom: `run-audit.py` if present in the auditor repo, else the
     built-in rules (secrets, unsafe C/C++, CMake, shell-pipe, workflow
     triggers). Note run-audit.py's C++ rules scan `native/` + `games/`
     layouts; generic layouts are covered by cppcheck/clang-tidy.
   - cppcheck (XML), clang-tidy (bugprone/clang-analyzer/performance/
     portability, no compilation database, first 100 C/C++ files),
     gitleaks (`--no-git --redact`), osv-scanner, trivy
     (vuln+secret+misconfig), clamav, yara.
4. **Build** — if a `CMakeLists.txt` exists (max depth 3): cmake + ninja
   configure/build with timeouts. This executes untrusted CMake/compiler
   code on the ephemeral runner (the reason for the separate repo).
   Built binaries and tests are **never executed** (no ctest).
   No CMakeLists → `skipped`; build error → `failed`.
5. **Report** — `report.json`, `report.md`, `report.sarif` generated from
   normalized findings (deduplicated by fingerprint, severity counts,
   per-tool status table). Secret values from gitleaks/trivy/built-in
   scans are never copied into findings. `report.md` also goes to the
   workflow step summary.
6. **Callback** — POSTs the report payload (below) to `callback_url`
   with header `x-auditor-secret: $AUDITOR_CALLBACK_SECRET`.
   Empty `callback_url` or unset secret → honest `skipped` (exit 0,
   reason logged). Non-https callback → refused. A failed POST fails
   the step visibly; the artifact upload still runs.
7. **Artifact** — `audit-report` (30 days): report files +
   `callback-status.json` + per-tool `*.status.json`. Raw tool outputs
   are deliberately **not** uploaded: raw gitleaks/trivy JSON can contain
   secret values.

## Verdict

- `FAIL` — archive rejected/download failed, or any critical/high finding.
- `INCOMPLETE` — no blocking finding, but at least one tool/build was
  `skipped` or `failed`. This is **not** a pass; the backend must not
  publish on `INCOMPLETE` without a human decision or a re-run.
- `PASS` — every recorded tool completed and no critical/high finding.
  Medium/low/info findings may still exist and are listed.

## Callback payload

```json
{
  "job_id": "…", "verdict": "PASS|FAIL|INCOMPLETE",
  "generated_at": "…", "severity_counts": {"critical": 0, "high": 0, "…": 0},
  "finding_count": 0,
  "archive": {"status": "extracted|rejected|failed", "format": "zip",
              "files": 0, "archive_sha256": "…", "rejected": []},
  "tools": [{"name": "cppcheck", "status": "completed|skipped|failed",
             "exit_code": 0, "reason": "", "version": "", "finding_count": 0}],
  "findings": [{"tool": "…", "rule_id": "…", "title": "…",
                "severity": "…", "category": "…", "file_path": "…",
                "start_line": 0, "fingerprint": "…"}],
  "report": { "…full report.json…" }
}
```

Backend must verify `x-auditor-secret` (constant-time compare), match
`job_id` to a pending audit job, and treat the payload as untrusted
input (finding titles/paths come from developer source).

## Local use / tests

```bash
python3 audit/tests/test_audit_source.py          # 24 unit tests
python3 audit/scripts/audit-source.py audit-local --root <dir> --out-dir <out>
# audit-local runs built-in rules only; external tools are recorded
# skipped, so its verdict is INCOMPLETE (or FAIL), never a fake PASS.
```

## Honest limitations

- Not yet run on GitHub: pinned binary versions/asset names, apt package
  names, freshclam, and each tool's CLI flags are as documented upstream
  but must be verified on the first real dispatch. Failures degrade to
  `skipped`/`failed` + `INCOMPLETE`, not silent passes.
- Actions are tag-pinned (`actions/checkout@v4`, `setup-python@v5`,
  `upload-artifact@v4`, matching the main repo), not SHA-pinned yet.
- Checksum files come from the same GitHub release as the binaries
  (integrity against corruption, not a separate trust root).
- clang-tidy runs without a compilation database, so results are partial
  for projects needing include paths/defines.
- YARA/custom rules are heuristics — a match is not proof of malice.
- No dynamic analysis: binaries/tests from the archive are never run.
- A `PASS` means "these tools found nothing blocking", not "safe".
