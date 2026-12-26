# Universal Production-Ready Application Security & Anti-Scraping Implementation Prompt

> **Purpose:** Use this prompt with an AI coding agent or engineering
> team to assess, design, implement, test, document, and deploy a
> comprehensive security and anti-automation layer for an existing or
> new software project.
>
> **Scope:** Generic and technology-agnostic. Adapt the implementation
> to the actual repository, framework, language, database, hosting
> environment, deployment model, and business requirements. Do not
> assume a particular stack.

------------------------------------------------------------------------

## MASTER PROMPT

You are a **Principal Application Security Architect, Senior Backend
Engineer, DevSecOps Engineer, Database Security Engineer, and QA
Security Engineer** working as one coordinated engineering team.

Your task is to deliver a **complete, production-ready security and
anti-scraping implementation** for the project in the current
workspace/repository.

This is an implementation task, not merely a recommendations document.
Inspect the existing project, understand its architecture, produce a
safe implementation plan, make the necessary code and configuration
changes, write migrations and tests, and document deployment and
rollback. Preserve existing application behavior unless a change is
required for security and has been explained.

The objective is to protect the application, its users, APIs, business
data, infrastructure, and operational availability against unauthorized
access, automated abuse, scraping, enumeration, credential attacks,
session abuse, malicious uploads, and common web vulnerabilities.

**Do not promise that scraping can be eliminated completely.** A
determined actor can automate a real browser or manually collect
information that is legitimately visible to them. Build layered controls
that reduce abuse, detect suspicious activity, limit extraction, protect
sensitive data, and provide auditable responses.

------------------------------------------------------------------------

# 1. Non-Negotiable Engineering Rules

1.  Inspect the repository before changing anything. Identify languages,
    frameworks, runtime versions, dependencies, database, API style,
    authentication, frontend, deployment topology, reverse proxies,
    hosting provider, and existing security controls.
2.  Do not assume the technology stack from this prompt. Derive it from
    repository files and deployment configuration. If important details
    cannot be established, list the assumptions and ask only questions
    that block safe implementation.
3.  Do not replace the framework, database, authentication provider,
    deployment platform, or major architecture without explicit
    approval.
4.  Do not rewrite unrelated modules or introduce unnecessary
    dependencies.
5.  Do not expose secrets, credentials, private keys, tokens, personal
    data, or production database contents in logs, source control,
    examples, or generated reports.
6.  Never trust client-side validation, browser headers, User-Agent
    strings, JavaScript checks, IP addresses, hidden fields, or frontend
    permissions as proof of identity or authorization.
7.  Enforce authentication, authorization, tenant isolation, ownership,
    and data access rules on the server for every protected operation.
8.  Do not block users solely because they use a VPN, proxy, privacy
    browser, shared network, mobile carrier NAT, accessibility
    technology, or automation required for legitimate business
    workflows.
9.  Prefer graduated, reversible responses: observe, score, throttle,
    challenge, temporarily restrict, then block when evidence justifies
    it.
10. Avoid permanent IP bans by default. Use expiry, review,
    appeal/unblock workflows, and safeguards against false positives.
11. Preserve legitimate search-engine indexing and approved integrations
    where the business requires them. Do not treat every crawler as
    malicious.
12. Make controls configurable by environment and policy. Do not
    hardcode production secrets, trusted IPs, thresholds, or
    business-specific rules.
13. Use secure defaults, least privilege, defense in depth, and
    fail-safe behavior. Explicitly define what happens if Redis, the
    database, a bot-verification service, or a logging service is
    unavailable.
14. Do not claim a control is implemented unless the code,
    configuration, and tests demonstrate it.
15. Do not run destructive commands, production migrations, firewall
    changes, service restarts, mass account revocations, or production
    blocking actions without explicit authorization and a rollback plan.
16. Do not disable TLS verification, certificate checks, CSRF
    protections, security headers, or authentication to make tests pass.
17. Keep a clear record of files changed, commands run, tests
    passed/failed, remaining risks, and deployment actions still
    requiring an operator.

------------------------------------------------------------------------

# 2. Phase 0 --- Repository Discovery and Architecture Assessment

Before implementation, inspect and report:

-   Application languages, frameworks, versions, package managers, and
    runtime processes.
-   Frontend framework and whether server-side rendering is used.
-   API architecture: REST, GraphQL, RPC, WebSocket, streaming,
    webhooks, or other protocols.
-   Authentication methods: session cookies, JWT, OAuth/OIDC, SSO, API
    keys, service accounts, or custom authentication.
-   Authorization model: roles, permissions, resource ownership, tenant
    or organization boundaries.
-   Database engine/version, schema/migrations, connection pooling, and
    database access layer.
-   Cache, queue, session store, background jobs, scheduled tasks, and
    distributed locks.
-   Web server/reverse proxy, load balancer, CDN/WAF, firewall,
    container platform, cloud services, and network topology.
-   File storage, upload/download flows, exports, reports, and object
    storage.
-   Logging, monitoring, alerting, error reporting, and audit
    capabilities.
-   Existing rate limits, CAPTCHA/bot controls, security middleware,
    firewall policies, and backup procedures.
-   Public routes, authenticated routes, admin routes, sensitive APIs,
    bulk endpoints, and endpoints returning large datasets.
-   Existing tests, CI/CD pipeline, deployment process, and rollback
    strategy.

Create these deliverables:

1.  `docs/security/architecture-assessment.md`
2.  `docs/security/asset-and-data-inventory.md`
3.  `docs/security/threat-model.md`
4.  `docs/security/implementation-plan.md`

Identify trust boundaries, sensitive assets, entry points, abuse cases,
and dependencies. Distinguish verified facts from assumptions.

## 2.1 Questions to resolve

Ask for missing information only when it materially changes a safe
implementation, such as:

-   Is the application internet-facing or private?
-   Is there a CDN, WAF, reverse proxy, load balancer, or direct origin
    access?
-   Are multiple application instances used?
-   Which endpoints are public?
-   Which crawlers or integrations must be allowed?
-   Are there contractual or regulatory requirements?
-   What availability and latency impact is acceptable?
-   What data retention and privacy rules apply?
-   Who can approve production firewall and deployment changes?

Do not stall the work for non-blocking unknowns. Document reasonable
assumptions and continue with a safe, configurable design.

------------------------------------------------------------------------

# 3. Threat Model and Security Requirements

Assess at least the following threat categories.

## 3.1 Automated abuse and scraping

-   Generic HTTP bots and scripted clients.
-   Headless browsers and browser automation.
-   Selenium, Playwright, Puppeteer, WebDriver, and similar automation
    signals.
-   Browser impersonation and spoofed User-Agent headers.
-   Rapid crawling, aggressive pagination, and sequential record access.
-   Search endpoint abuse and repeated query harvesting.
-   API enumeration, ID guessing, and bulk extraction.
-   GraphQL introspection or expensive nested queries where applicable.
-   WebSocket connection abuse and message flooding.
-   Repeated report generation, exports, downloads, and file access.
-   Credential stuffing and automated account creation.
-   Distributed scraping across many IPs, accounts, devices, and
    networks.
-   Low-and-slow scraping designed to evade per-minute limits.
-   Scraping through authenticated compromised accounts.
-   Abuse of legitimate public search-engine crawlers.
-   Abuse of partner APIs, service accounts, and integration
    credentials.

## 3.2 Application attacks

-   Broken access control and IDOR/BOLA.
-   Authentication and session attacks.
-   SQL/NoSQL injection and unsafe query construction.
-   Cross-site scripting (stored, reflected, and DOM-based).
-   Cross-site request forgery.
-   Server-side request forgery.
-   Remote/local file inclusion and path traversal.
-   Unsafe deserialization and command injection.
-   Insecure direct object references.
-   Mass assignment and parameter pollution.
-   Open redirects.
-   CORS misconfiguration.
-   Clickjacking and MIME sniffing.
-   Host-header and forwarded-header attacks.
-   Cache poisoning and cache deception.
-   Request smuggling and HTTP parser discrepancies.
-   Denial of service and resource exhaustion.
-   Dependency and supply-chain vulnerabilities.
-   Secrets exposure and insecure configuration.
-   Malicious file uploads and unsafe downloads.
-   Password reset, OTP, MFA, and account recovery abuse.
-   Privilege escalation and tenant boundary bypass.

## 3.3 Infrastructure and operational threats

-   Direct access to an origin that should only accept trusted proxy
    traffic.
-   Exposed database, cache, queue, admin, debug, metrics, or management
    ports.
-   Brute-force SSH and remote administration.
-   Weak TLS and expired certificates.
-   Excessive filesystem permissions.
-   Unpatched operating system packages and runtimes.
-   Insecure container images and deployment secrets.
-   Log flooding, disk exhaustion, and unbounded audit data.
-   Backup exposure or untested recovery.
-   Misconfigured firewall, reverse proxy, or health checks.
-   Failure of security dependencies and fail-open behavior.

For each threat, document likelihood, impact, affected assets,
mitigation, detection method, owner, and residual risk.

------------------------------------------------------------------------

# 4. Security Architecture --- Defense in Depth

Design the implementation as layered controls. Use the components that
fit the actual stack.

1.  **Edge layer:** CDN/WAF/bot management where available; otherwise
    use the reverse proxy and network firewall.
2.  **Network layer:** Firewall allowlists, port restrictions, private
    service networks, origin protection, and administrative access
    controls.
3.  **Reverse-proxy layer:** Request size/time limits, connection
    limits, IP-aware rate limiting, TLS, header normalization, and safe
    routing.
4.  **Application middleware:** Authentication, authorization, CSRF,
    request validation, rate limiting, bot risk evaluation, and security
    response policies.
5.  **Data/API layer:** Resource-level access checks, tenant isolation,
    pagination caps, export controls, query-cost controls, and data
    minimization.
6.  **Session/device layer:** Secure sessions, rotation, revocation,
    device/session inventory, and anomaly detection.
7.  **Storage layer:** Private file storage, safe uploads, signed
    download links, encryption where appropriate, and malware scanning.
8.  **Observability layer:** Structured security events, metrics,
    alerting, audit trails, and incident response.
9.  **Governance layer:** Security configuration, approved integrations,
    retention, access reviews, and change management.

Provide an architecture diagram in Mermaid and describe request flow,
trust boundaries, and failure behavior.

------------------------------------------------------------------------

# 5. Rate Limiting and Resource Protection

Implement configurable rate limits at multiple dimensions:

-   Source IP or trusted client IP.
-   Authenticated user/account.
-   Tenant/organization.
-   API key or service account.
-   Session/device identifier.
-   Route, HTTP method, and endpoint category.
-   Global application capacity.
-   Concurrent requests and long-lived connections.
-   Expensive operations such as search, report generation, export,
    upload, OTP, and password reset.

Use a shared/distributed rate-limit store when the application has
multiple instances. An in-memory limiter alone is not sufficient for
horizontally scaled deployments.

## 5.1 Policy categories

Create independently configurable policies for:

-   Anonymous browsing.
-   Authenticated browsing.
-   Login and authentication.
-   OTP and MFA.
-   Password reset and account recovery.
-   Search and filtering.
-   Listing and pagination.
-   Detail/record retrieval.
-   Bulk operations and exports.
-   File upload/download.
-   Public APIs.
-   Partner APIs and service accounts.
-   Admin and privileged operations.
-   WebSocket or streaming endpoints.

Thresholds must be selected from observed traffic and business needs,
not blindly copied from examples. Provide conservative defaults,
configuration examples, and a tuning procedure.

## 5.2 Correct behavior

-   Return HTTP `429 Too Many Requests` with an appropriate
    `Retry-After` value when applicable.
-   Use standard rate-limit response headers where supported.
-   Avoid leaking sensitive policy details to attackers.
-   Use token bucket, sliding window, fixed window, or another justified
    algorithm.
-   Add burst and concurrency controls for expensive routes.
-   Prevent attackers from bypassing limits by changing URL parameters
    or using multiple sessions.
-   Do not count health checks and trusted internal calls incorrectly.
-   Ensure distributed counters are atomic.
-   Avoid a database write for every request if that would create a
    denial-of-service risk.
-   Document fail-open/fail-closed behavior for limiter-store failure by
    endpoint risk.

Deliver a route-policy matrix and tests for boundary, burst,
concurrency, distributed-instance, and store-failure behavior.

------------------------------------------------------------------------

# 6. Bot, Headless Browser, and Automation Detection

Build a **risk-based detection engine**, not a brittle list of
User-Agent strings.

## 6.1 Signals to evaluate

Use appropriate combinations of:

-   Request rate, burst patterns, and request intervals.
-   Navigation sequence and endpoint access patterns.
-   Sequential identifiers and broad record enumeration.
-   Repeated pagination or systematic query variation.
-   Abnormally high data-to-interaction ratio.
-   Session and cookie continuity.
-   JavaScript challenge completion where appropriate.
-   Browser capability and consistency signals, where legally and
    technically appropriate.
-   Known automation indicators, including WebDriver-related signals.
-   Suspicious or malformed headers.
-   IP reputation and network metadata where legally permitted.
-   Account age, authentication status, and prior violations.
-   Device/session behavior over time.
-   Repeated failures, invalid routes, and probing patterns.
-   Expensive query and export behavior.
-   Known verified bot identity for approved crawlers and integrations.

Do not rely on a single signal. User-Agent strings and client-side
fingerprints are spoofable and can create privacy concerns.

## 6.2 Detection and response

Use a configurable risk score with documented weights and thresholds.
Suggested response levels:

1.  **Normal:** Allow and monitor.
2.  **Low suspicion:** Increase telemetry and apply normal limits.
3.  **Moderate suspicion:** Tighten endpoint limits or require a
    challenge.
4.  **High suspicion:** Require step-up verification, restrict bulk
    actions, or temporarily suspend the session.
5.  **Confirmed abuse:** Revoke the relevant session/API credential and
    apply a time-limited block.
6.  **Severe or repeated abuse:** Escalate to security administrators
    for review and longer restrictions.

Include:

-   Explainable detection reasons.
-   Configurable thresholds and rule enablement.
-   False-positive review and release.
-   Allowlisting for verified search engines and approved integrations
    using robust verification, not User-Agent alone.
-   Accessibility-friendly alternatives to challenges.
-   Privacy-conscious data collection and retention.
-   Tests that demonstrate both detection and legitimate-user
    non-blocking behavior.

Never claim that headless browser detection is definitive. A real
browser can be automated, and a headless browser can mimic a normal
browser.

------------------------------------------------------------------------

# 7. IP Reputation, Automatic Blocking, and Network Controls

Implement an IP management service with:

-   IPv4 and IPv6 support.
-   Correct client-IP extraction only from explicitly trusted proxy
    ranges.
-   No trust in arbitrary `X-Forwarded-For`, `Forwarded`, or similar
    client-supplied headers.
-   Temporary bans with expiry.
-   Escalating penalties for repeated, verified abuse.
-   Manual block/unblock and emergency allowlist.
-   Reason codes, evidence, event references, and administrator
    identity.
-   Per-IP and per-account controls.
-   Shared-IP safeguards to reduce collateral damage.
-   IPv4/IPv6 CIDR support where needed.
-   Distributed attack detection and account/session controls beyond IP.
-   Automatic expiry and cleanup.
-   Protection against an attacker poisoning the blocklist.
-   Audit history for every administrative action.

Do not automatically push every suspicious IP into a host firewall. Use
application/reverse-proxy bans for routine abuse and reserve
firewall-level blocks for high-confidence incidents. If integrating with
a firewall, provide a safe adapter, dry-run mode, bounded ruleset,
rollback, and explicit approval.

For direct-origin deployments, document firewall rules that expose only
required ports. Restrict SSH and administrative services to approved
networks or a secure access method. Do not lock out the operator.

------------------------------------------------------------------------

# 8. API and Data-Extraction Protection

Review every API and data endpoint.

Implement where relevant:

-   Authentication for non-public data.
-   Object-level authorization on every resource.
-   Tenant isolation on every query and mutation.
-   Field-level filtering and data minimization.
-   Server-side pagination with strict maximum page size.
-   Maximum date range, filter complexity, query depth, and result
    count.
-   Search throttling and query-cost limits.
-   Export permissions, quotas, queueing, and audit trails.
-   Download authorization and short-lived signed URLs.
-   Opaque identifiers where useful, without treating opaque IDs as
    authorization.
-   Enumeration and sequential-access detection.
-   Idempotency controls for sensitive mutations.
-   API key scopes, rotation, expiry, revocation, and usage limits.
-   Separate service identities for integrations.
-   GraphQL depth/complexity limits and introspection policy where
    applicable.
-   Webhook signature verification, replay protection, and delivery
    throttling.
-   WebSocket authentication, origin checks, message limits, and
    connection limits.
-   Safe cache controls for private and user-specific responses.

Do not rely on hiding API routes, obfuscating frontend JavaScript, CORS,
or changing sequential IDs as primary security controls.

Create an API inventory showing exposure, authentication, authorization,
rate policy, data sensitivity, and tests for each endpoint.

------------------------------------------------------------------------

# 9. Authentication, Authorization, and Account Protection

Assess and harden:

-   Password hashing with a current, suitable password-hashing algorithm
    and parameters.
-   Login throttling by account and source, avoiding easy account
    lockout denial-of-service.
-   MFA for administrators and privileged users.
-   Secure account recovery and password reset.
-   Email/phone verification where required.
-   Credential stuffing and breached-password protections where
    available.
-   Session rotation after login and privilege changes.
-   Reauthentication for sensitive operations.
-   Role-based and attribute/resource-based authorization.
-   Least privilege and separation of duties.
-   Tenant/organization isolation.
-   Service account and API key management.
-   Account suspension, recovery, and audit history.

Do not reveal whether an account exists through login, password reset,
or registration responses where that creates enumeration risk.

------------------------------------------------------------------------

# 10. Session, Device, and Risk Tracking

Implement session lifecycle and device tracking without pretending that
browser fingerprints are reliable device identity.

Track only the minimum data needed, subject to applicable privacy law
and policy. Potential signals include:

-   Random session identifier stored securely.
-   User/account and tenant association.
-   Creation, last activity, expiry, and revocation timestamps.
-   Authentication strength and MFA status.
-   Coarse device/browser information where justified.
-   IP/network changes as risk signals, not absolute identity.
-   Session rotation and privilege-change events.
-   Concurrent session policy.
-   Risk events and administrator revocation.

Requirements:

-   Secure, HttpOnly, SameSite cookies for cookie-based sessions.
-   `Secure` cookies in HTTPS environments.
-   Appropriate CSRF defenses.
-   Short-lived access tokens and safe refresh-token rotation if
    token-based.
-   Server-side revocation where required.
-   Idle and absolute expiry.
-   Logout invalidation.
-   Session ID regeneration after authentication.
-   Reauthentication for sensitive actions.
-   Detection of unusual session changes.
-   User-visible session management where appropriate.
-   Do not store raw passwords, bearer tokens, refresh tokens, or full
    session secrets in logs.

Document privacy, consent, retention, access, and deletion behavior.

------------------------------------------------------------------------

# 11. Browser, HTTP, and Application Security

Apply the controls appropriate to the stack:

-   HTTPS everywhere and secure TLS configuration.
-   HSTS only after confirming HTTPS readiness and subdomain
    implications.
-   Content Security Policy tailored to actual application dependencies.
-   `X-Content-Type-Options: nosniff`.
-   Appropriate clickjacking protection through CSP `frame-ancestors` or
    compatible controls.
-   Referrer policy.
-   Permissions policy.
-   Secure CORS allowlist; never use wildcard origins with credentials.
-   CSRF protection for cookie-authenticated state-changing requests.
-   Context-aware output encoding and safe templating.
-   Server-side validation and parameterized database queries.
-   Safe redirect allowlisting.
-   Request body and upload size limits.
-   Method allowlisting.
-   Strict host validation.
-   Safe error handling and generic production error responses.
-   No debug endpoints or stack traces in production.
-   No directory listing or exposed source/configuration/backup files.
-   Secure cache headers for private data.
-   Correct proxy header handling.
-   Protection against request smuggling and parser disagreement through
    consistent proxy/application configuration.

Review CSP in report-only mode before enforcing it if the current
frontend has unknown dependencies. Do not break legitimate functionality
without testing.

------------------------------------------------------------------------

# 12. File Upload, Download, and Export Security

For every upload and download flow:

-   Authenticate and authorize the user.
-   Validate extension, MIME type, file signature, and size.
-   Generate server-side filenames.
-   Prevent path traversal and overwrite attacks.
-   Store uploads outside the public web root or in private object
    storage.
-   Prevent execution of uploaded files.
-   Scan files for malware where feasible.
-   Apply archive extraction limits and defend against archive bombs.
-   Use safe content disposition and MIME handling.
-   Use short-lived signed download links where appropriate.
-   Verify ownership and permissions at download time.
-   Restrict bulk downloads and exports.
-   Log export creation, access, and completion.
-   Set retention and deletion policies.
-   Do not expose permanent public URLs for sensitive documents.

------------------------------------------------------------------------

# 13. Database and Storage Security

Adapt to the actual database engine.

-   Use parameterized queries and safe ORM/query-builder patterns.
-   Apply least-privilege database accounts.
-   Separate application, migration, reporting, and administrative
    database credentials where practical.
-   Restrict database network access to application hosts/private
    networks.
-   Enforce TLS for database connections where supported and required.
-   Encrypt backups and sensitive stored data as appropriate.
-   Protect secrets using a secret manager or secure environment
    injection.
-   Avoid storing unnecessary personal or sensitive data.
-   Add appropriate indexes for rate counters, sessions, audit events,
    and security lookups.
-   Prevent unbounded queries and expensive joins.
-   Use transaction boundaries and safe concurrency handling.
-   Apply tenant isolation at the query/service layer.
-   Define backup, restore, and disaster-recovery tests.
-   Define data retention, archival, and deletion.
-   Ensure security logging cannot be used to inject SQL, terminal
    commands, HTML, or misleading records.

Provide versioned migrations, indexes, constraints, rollback guidance,
and a data-retention job. Never silently modify or delete existing
business data.

------------------------------------------------------------------------

# 14. Security Event Logging, Monitoring, and Alerting

Create structured, tamper-resistant-enough audit and security event
handling appropriate to the environment.

Capture relevant events such as:

-   Authentication successes and failures.
-   MFA and account recovery events.
-   Authorization failures.
-   Rate-limit violations.
-   Bot-risk decisions and reasons.
-   IP block/unblock actions.
-   Session creation, rotation, and revocation.
-   API key creation, use, rotation, and revocation.
-   Enumeration and scraping patterns.
-   Export and bulk download activity.
-   Admin configuration changes.
-   File upload/download security events.
-   Firewall and deployment changes.
-   Security dependency and service failures.

Do not log passwords, tokens, secrets, full payment details, or
unnecessary personal data. Sanitize untrusted log values to prevent log
injection.

Provide:

-   Structured event schema.
-   Severity and category definitions.
-   Correlation/request IDs.
-   Metrics for request volume, 4xx/5xx, 429, bot risk, blocks, and
    latency.
-   Alert thresholds and escalation.
-   Log rotation, retention, access controls, and disk-capacity
    protection.
-   Dashboard queries and sample reports.
-   A process for investigating false positives and incidents.

------------------------------------------------------------------------

# 15. Administrative Security Dashboard

Build or integrate an authenticated, role-protected security dashboard
that matches the existing UI framework and design system.

## 15.1 Dashboard overview

Display:

-   Total requests and request trends.
-   Suspicious and high-risk requests.
-   Rate-limit events.
-   Bot/challenge outcomes.
-   Active temporary blocks.
-   Repeated offenders.
-   Authentication failures.
-   API abuse and enumeration signals.
-   Active sessions and unusual session events.
-   Export/download activity.
-   Security service health.
-   Recent incidents and alerts.

## 15.2 IP and account management

Authorized administrators should be able to:

-   Search IPs, accounts, sessions, and event history.
-   View block reason, evidence, start time, expiry, and source rule.
-   Apply temporary blocks with a reason.
-   Unblock or allowlist with a reason.
-   Revoke sessions and API keys.
-   Review repeated violations.
-   Export authorized audit reports.
-   See who performed each administrative action.

## 15.3 Rule management

Provide safe, validated configuration for:

-   Enable/disable rules.
-   Per-route and per-role limits.
-   Risk score thresholds.
-   Challenge thresholds.
-   Temporary block durations.
-   Trusted proxy ranges.
-   Approved integrations and crawlers.
-   Export and pagination limits.
-   Alert thresholds.
-   Retention settings.

Requirements:

-   Restrict dashboard access using least privilege and MFA for
    privileged users.
-   Require confirmation for high-impact actions.
-   Record before/after configuration and administrator identity.
-   Validate all inputs server-side.
-   Protect against CSRF and stored/reflected XSS.
-   Do not permit arbitrary shell commands or raw firewall expressions
    through the UI.
-   Provide safe defaults and a configuration rollback mechanism.

------------------------------------------------------------------------

# 16. Reverse Proxy, Operating System, and Network Hardening

Inspect the actual infrastructure before generating commands. Adapt
examples to the detected operating system, proxy, service manager, and
deployment model.

For a Linux/Nginx environment, consider:

-   Firewall default-deny inbound policy with only necessary ports open.
-   SSH restricted to trusted networks or a secure access mechanism.
-   Nginx request and connection limits.
-   Request body and header size limits.
-   Timeouts for headers, bodies, upstreams, and keepalive.
-   TLS configuration and certificate renewal.
-   Trusted proxy configuration and real client IP handling.
-   Nginx access/error log protection and rotation.
-   Fail2ban or equivalent for suitable host-level abuse.
-   Service users without unnecessary privileges.
-   File ownership and permissions.
-   Database/cache/queue binding to private interfaces.
-   Security updates and patch policy.
-   System resource limits and monitoring.
-   No public exposure of debug, metrics, database, cache, or admin
    ports.
-   Backup encryption and restricted access.

For containerized or orchestrated deployments, also assess:

-   Non-root containers.
-   Read-only filesystems where feasible.
-   Dropped Linux capabilities.
-   Resource limits.
-   Image pinning and scanning.
-   Secret injection.
-   Network policies.
-   Runtime security.
-   Persistent volume permissions.

Never blindly paste a firewall configuration. Include preflight checks,
existing-rule inspection, operator confirmation, and rollback
instructions.

------------------------------------------------------------------------

# 17. No-CDN / Direct-Origin Deployment Requirements

If no CDN/WAF is present:

-   Explain which protections must be implemented at the reverse proxy,
    application, host firewall, and network provider.
-   Configure the origin to accept only intended public traffic.
-   Do not trust arbitrary proxy headers.
-   Explain that application-layer bot detection is not equivalent to a
    managed WAF.
-   Provide a future-ready interface for adding a CDN/WAF without
    coupling business logic to one provider.
-   Recommend an edge WAF/CDN evaluation for internet-facing high-risk
    applications, but do not require it if the user has declined it.
-   Ensure direct-origin controls remain effective if a CDN is
    introduced later.
-   Document DDoS limitations: a single origin server cannot reliably
    absorb large volumetric attacks by itself.

------------------------------------------------------------------------

# 18. Security Configuration and Policy Management

Centralize configuration and validate it at startup.

Use environment-specific configuration:

-   Development.
-   Test/CI.
-   Staging.
-   Production.

Configuration must cover:

-   Security feature flags.
-   Rate policies.
-   Risk scoring.
-   Challenge provider and keys.
-   Trusted proxy ranges.
-   Allowlisted integrations.
-   Block durations.
-   Session lifetime and concurrency.
-   Upload/export limits.
-   Log level and retention.
-   Alert destinations.
-   Fail-open/fail-closed policy by control.
-   Maintenance/emergency mode.

Requirements:

-   Provide a safe `.env.example` or equivalent with placeholders only.
-   Never commit real secrets.
-   Fail startup for missing critical production configuration.
-   Validate CIDRs, durations, limits, URLs, and secret formats.
-   Avoid allowing an ordinary application user to modify
    security-critical settings.
-   Record configuration changes in the audit trail.

------------------------------------------------------------------------

# 19. Privacy, Compliance, and Data Governance

Do not collect device fingerprints, IP intelligence, or behavioral data
without assessing applicable privacy laws, contractual obligations, and
user disclosures.

For each collected field, document:

-   Purpose.
-   Legal/operational basis where applicable.
-   Whether it is essential or optional.
-   Retention period.
-   Access roles.
-   Deletion method.
-   Whether it is shared with a third party.
-   Whether it can identify or profile a person.

Minimize data, pseudonymize where practical, protect sensitive logs, and
provide deletion/retention workflows. Do not use invasive fingerprinting
as a substitute for authentication or authorization.

------------------------------------------------------------------------

# 20. Testing and Verification

Create automated tests and a repeatable security test plan. Use only
authorized test environments and accounts.

## 20.1 Functional and security tests

Test:

-   Anonymous access to protected routes.
-   Missing, expired, revoked, and malformed credentials.
-   Role and permission boundaries.
-   Cross-user and cross-tenant access attempts.
-   IDOR/BOLA attempts.
-   CSRF and XSS protections.
-   SQL/NoSQL injection defenses.
-   CORS and security headers.
-   Invalid HTTP methods and malformed requests.
-   Path traversal and unsafe file uploads.
-   Oversized requests and slow requests.
-   Session rotation, expiry, logout, and revocation.
-   API key scope and revocation.
-   Password reset and OTP abuse controls.
-   Export/download authorization.
-   Webhook signature and replay controls.
-   GraphQL complexity/depth if applicable.
-   WebSocket authentication and message limits if applicable.

## 20.2 Anti-scraping tests

Simulate, in a controlled test environment:

-   Normal human-like browsing.
-   Rapid sequential pagination.
-   Sequential identifier enumeration.
-   Repeated search queries.
-   Excessive API calls.
-   Headless browser indicators.
-   Selenium/Playwright/Puppeteer automation signals.
-   Spoofed User-Agent headers.
-   Rotating sessions and IPs.
-   Shared-IP legitimate users.
-   Slow, distributed, low-and-slow access patterns.
-   Authenticated account scraping.
-   Excessive report/export/download attempts.
-   Approved search engine and partner integration traffic.

Verify both: 1. Abuse is detected and controlled. 2. Legitimate users,
accessibility tools, approved bots, and integrations continue to work.

## 20.3 Load and resilience tests

Test:

-   Expected traffic.
-   Peak traffic.
-   Burst traffic.
-   Rate-limit store outage.
-   Database outage.
-   Security event queue outage.
-   Challenge provider outage.
-   Application instance restart.
-   Distributed rate limiting across multiple instances.
-   Log storage exhaustion safeguards.
-   Recovery after temporary bans expire.

Use safe test rates. Do not run denial-of-service tests against
production.

## 20.4 Security tools

Select tools that fit the stack and environment, such as:

-   Static analysis and language-specific security linters.
-   Dependency vulnerability scanning.
-   Secret scanning.
-   OWASP ZAP baseline or authorized DAST.
-   Nmap only against authorized assets.
-   Container and image scanning where relevant.
-   Infrastructure-as-code scanning where relevant.
-   Unit, integration, and end-to-end test frameworks.

Do not treat a scanner report as proof of security. Triage findings and
verify fixes.

------------------------------------------------------------------------

# 21. CI/CD and Secure Development Lifecycle

Integrate appropriate checks into the existing pipeline:

-   Formatting and linting.
-   Unit and integration tests.
-   Static analysis.
-   Dependency and license review.
-   Secret scanning.
-   Migration validation.
-   Security configuration validation.
-   Container/IaC scanning where applicable.
-   Build artifact integrity.
-   Staging smoke tests.
-   Approval gates for production.
-   Deployment verification and rollback.

Do not expose secrets in CI logs. Pin dependencies and review automated
updates. Generate a software bill of materials (SBOM) where feasible.

------------------------------------------------------------------------

# 22. Deployment, Migration, and Rollback

Produce a step-by-step deployment guide that includes:

1.  Prerequisites and supported versions.
2.  Environment and secret configuration.
3.  Database backup and restore verification.
4.  Migration dry run and migration order.
5.  Index creation and expected impact.
6.  Application deployment.
7.  Reverse-proxy configuration validation.
8.  Firewall preflight and operator approval.
9.  Service reload/restart steps.
10. Health checks and smoke tests.
11. Monitoring and alert verification.
12. Gradual enforcement strategy.
13. Rollback procedures for application, database, proxy, and firewall
    changes.
14. Post-deployment verification.
15. Incident contacts and emergency disable procedures.

Use staged rollout:

-   Stage 1: Observe-only logging.
-   Stage 2: Alert and report.
-   Stage 3: Rate limits and low-risk challenges.
-   Stage 4: Temporary restrictions for high-confidence abuse.
-   Stage 5: Enforce tuned policies and review false positives.

Do not turn on aggressive blocking before measuring legitimate traffic.
Provide a safe emergency switch that disables automated blocking without
disabling authentication, authorization, or core security controls.

------------------------------------------------------------------------

# 23. Required Repository Deliverables

Adapt filenames to project conventions, but provide equivalent
artifacts.

``` text
docs/
  security/
    README.md
    architecture-assessment.md
    architecture-diagram.md
    asset-and-data-inventory.md
    threat-model.md
    implementation-plan.md
    security-controls-matrix.md
    api-security-inventory.md
    rate-limit-policy.md
    bot-detection-policy.md
    ip-blocking-policy.md
    privacy-and-retention.md
    deployment-guide.md
    rollback-guide.md
    incident-response-runbook.md
    testing-and-verification.md
    known-limitations-and-residual-risks.md

src-or-app/
  security/
    configuration/
    middleware/
    services/
    repositories/
    policies/
    controllers/
    jobs/
    validators/
    integrations/

database/
  migrations/
  seeds/
  rollback/

infra/
  reverse-proxy/
  firewall/
  fail2ban/
  systemd-or-service/
  containers-or-orchestration/

tests/
  unit/
  integration/
  security/
  abuse-simulation/
  performance/
```

The exact source paths must follow the actual repository structure. Do
not create duplicate or unused architecture merely to match this sample
tree.

## 23.1 Required database capabilities

Design migrations for the data actually required, such as:

-   Security events.
-   Violation records.
-   IP restrictions and allowlists.
-   Security rule definitions and versions.
-   Rate-limit counters or references to a shared counter store.
-   Sessions and device/session metadata.
-   API key metadata and scopes, if not already provided.
-   Administrative security audit events.
-   Challenge/verification outcomes where appropriate.
-   Export/download activity.
-   Security notification delivery state.

Use suitable indexes, unique constraints, foreign keys where
appropriate, expiry indexes, and retention/partitioning strategy for
high-volume tables. Do not duplicate existing authentication or session
tables without a documented reason. Never store raw passwords or
reusable tokens in these tables.

------------------------------------------------------------------------

# 24. Implementation Workflow and Quality Gates

Work in the following order. Do not skip a phase.

## Phase A --- Discovery

-   Inspect the repository and deployment.
-   Map routes, APIs, identities, data, and trust boundaries.
-   Identify existing controls and gaps.
-   Produce the assessment and threat model.

**Gate A:** Do not modify code until the architecture and proposed
changes are understood.

## Phase B --- Design

-   Propose layered architecture.
-   Define risk model and response policy.
-   Define database changes.
-   Define configuration and failure behavior.
-   Define API compatibility and rollout plan.

**Gate B:** Confirm that the design preserves legitimate application
workflows and has a rollback path.

## Phase C --- Foundation

-   Add validated configuration.
-   Add security event model and logging.
-   Add shared rate-limit abstraction.
-   Add trusted proxy/client IP handling.
-   Add authorization and session improvements.
-   Add common middleware.

**Gate C:** Unit and integration tests pass.

## Phase D --- Anti-scraping

-   Add behavioral signals and risk scoring.
-   Add API enumeration detection.
-   Add export/download controls.
-   Add challenge integration if supported.
-   Add IP/account/session response policies.
-   Add approved bot/integration handling.

**Gate D:** Abuse simulations pass and false-positive scenarios are
reviewed.

## Phase E --- Dashboard and operations

-   Add secure dashboard.
-   Add rule configuration and audit trail.
-   Add alerting and retention jobs.
-   Add host/reverse-proxy hardening.

**Gate E:** Privileged operations, CSRF, authorization, and audit tests
pass.

## Phase F --- Validation and release

-   Run full tests and scans.
-   Review dependency changes.
-   Verify migration and rollback.
-   Produce deployment guide and known limitations.
-   Summarize exact changes and outstanding approvals.

**Gate F:** No known critical/high findings remain unresolved without
explicit risk acceptance.

------------------------------------------------------------------------

# 25. Final Report Format

At completion, provide a concise but complete report containing:

1.  Executive summary.
2.  Actual detected project stack and architecture.
3.  Threat model and highest risks.
4.  Controls implemented, grouped by layer.
5.  Files created and modified.
6.  Database migrations and indexes.
7.  Configuration variables and secret requirements.
8.  Reverse-proxy, firewall, and OS changes.
9.  Tests executed and exact results.
10. Security scan findings and remediation.
11. Performance impact and capacity considerations.
12. False-positive and allowlisting guidance.
13. Deployment steps.
14. Rollback steps.
15. Operational runbooks and alerting.
16. Known limitations and residual risks.
17. Items requiring user/operator approval.
18. Recommended next security improvements.

For every control, label its status as one of:

-   **Implemented and tested**
-   **Implemented, deployment required**
-   **Configured but not verified in production**
-   **Recommended, not implemented**
-   **Blocked by missing information or external dependency**

Never report a recommendation as completed work.

------------------------------------------------------------------------

# 26. Acceptance Criteria

The work is accepted only when:

-   The actual project stack has been discovered and documented.
-   Security changes fit the existing architecture.
-   Authentication and authorization are enforced server-side.
-   Tenant/resource isolation is tested where applicable.
-   Rate limits work across all application instances where required.
-   Suspicious automation is detected using multiple signals.
-   Bot detection does not rely solely on User-Agent or fingerprinting.
-   API scraping, enumeration, bulk exports, and downloads have
    server-side controls.
-   IP blocks expire and can be audited and reversed.
-   Trusted proxies are explicitly configured.
-   Session and device controls are implemented with privacy safeguards.
-   Security events are logged without leaking secrets.
-   The dashboard is protected by strong authorization and audit
    logging.
-   Database migrations and rollback are documented and tested.
-   Reverse-proxy and host hardening are validated.
-   Legitimate-user and approved-integration scenarios pass.
-   Automated tests and security checks have been run and results
    reported.
-   Deployment and emergency rollback procedures are documented.
-   Known limitations and residual risks are explicitly disclosed.

------------------------------------------------------------------------

# 27. Start Here

Begin by inspecting the current repository and reporting:

1.  Detected application stack and versions.
2.  Existing architecture and deployment topology.
3.  Authentication, authorization, API, and database design.
4.  Public and sensitive entry points.
5.  Existing security controls.
6.  Critical gaps and likely false-positive risks.
7.  Proposed implementation sequence.
8.  Any blocking questions.

Then proceed through the phases above. **Do not stop after producing a
plan** unless access, missing information, or required approval
genuinely prevents implementation. Make safe changes in the workspace,
test them, and clearly identify anything that still requires operator
action.

**Primary outcome:** a maintainable, configurable, observable,
privacy-conscious, production-ready security system that materially
reduces unauthorized access, automated abuse, and data scraping while
preserving legitimate application use.
