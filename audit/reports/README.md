# Audit reports
Generated reports (report.json/.sarif/.md/.html, sbom.cdx.json, audit.db) are
written here by run-audit.py locally and uploaded as GitHub Actions artifacts
in CI. Do not commit generated reports or audit.db (see .gitignore additions
recommended in docs/security/OPERATIONS.md); they may contain finding metadata.
