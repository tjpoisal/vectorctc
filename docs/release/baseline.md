# Canonical release baseline

The public `tjpoisal/vectorctc` repository is the canonical source for the free Apache-2.0 CLI, local MCP server and companion skills. Version 0.5.0 is a release candidate, not a registry publication. Public PR #3 carries release hardening and distribution preparation; reuse it rather than creating a duplicate.

`Cimbro-LLC/vectorctc` is a private development/hosted application repository. Its older core is not an alternate npm release source. Its existing PR #1 (`licensing/apache-2.0`) preserves the Apache core/proprietary web boundary and contains dependency remediation. Neither repository's history is blindly merged into the other. The public repository was created as a sanitized snapshot; private commits do not share a safe release lineage. Do not copy private hosted code into the public core.

Do not synchronize unrelated version numbers: hosted implementation 0.1.0 and companion manifests 0.1.0 have their own versions. The two CLI aliases, npm artifact, CLI version output and future GitHub release must all refer to the same tested core SHA and 0.5.0 version. The public LICENSE and NOTICE travel with the tarball and skill ZIPs.

Release blockers: authenticated npm ownership or configured trusted publisher; public release tag; clean cross-platform CI; actual host-client acceptance; final hosted entitlements/pricing and secure tenant storage before paid launch. A prepared ZIP, validated manifest or green unit suite is not marketplace approval.
