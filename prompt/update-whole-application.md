

# Master Implementation Prompt – Real Estate Due Diligence Platform, Role-Based Access, CRM, SEO & Performance Optimization

## 1. Your Role

You are the **Principal Software Architect, Full-Stack Development Lead, UI/UX Specialist, Security Engineer, CRM Architect, SEO/AEO/GEO Specialist, and Performance Optimization Engineer**.

Your responsibility is to analyze and enhance the existing real estate due diligence application using its existing architecture, codebase, database, components, and design system.

This is an enhancement of an existing application, not a request to rebuild it from scratch.

You must inspect the existing project before making any modifications.

Your goal is to deliver a production-ready real estate due diligence and sales management platform with three primary access levels:

1. Public Visitor
2. Sales Agent
3. Administrator

All changes must preserve existing functionality unless explicitly requested otherwise.

---

# 2. Mandatory Initial Project Analysis

Before implementation, investigate the complete existing project.

Inspect:

- Frontend architecture and components.
- Backend architecture and APIs.
- Database schema and relationships.
- Authentication and authorization.
- Existing user roles.
- Project details and due diligence modules.
- Existing sidebar and navigation.
- Existing Final Recommendation section.
- Existing enquiry functionality.
- Existing admin functionality.
- Image and document loading mechanisms.
- Existing SEO implementation.
- Existing deployment configuration.

Identify all affected files and modules.

Create an implementation plan with:

- Feature.
- Existing implementation.
- Required changes.
- Affected files.
- Database changes.
- API changes.
- Dependencies.
- Testing requirements.

Do not start modifying files until the discovery and implementation plan are complete.

---

# 3. Role-Based Access Control (RBAC)

Implement a centralized, secure role-based access control system.

The application must support the following access levels.

| Feature | Public Visitor | Sales Agent | Administrator |
|---|---|---|---|
| Project header | Visible | Full access | Full access |
| Project overview | Visible | Full access | Editable |
| Key facts | Visible, except location | Full access | Editable |
| MahaRERA registration | Visible | Full access | Editable |
| Project location | Locked | Full access | Editable |
| Financial analysis | Locked | Full access | Editable |
| Legal due diligence | Locked | Full access | Editable |
| Construction analysis | Locked | Full access | Editable |
| Developer analysis | Locked | Full access | Editable |
| Amenities and specifications | Locked | Full access | Editable |
| Documents and reports | Locked | Full access | Editable |
| Risk assessment | Locked | Full access | Editable |
| Final recommendation | Locked | Full access | Editable |
| Sales CRM | No access | Authorized sales access | Full access |
| User management | No access | No access | Full access |
| Project management | No access | View as authorized | Full access |

Use the existing project modules as the source of truth. Do not remove or duplicate sections unnecessarily.

## 3.1 Public Visitor Access

Unauthenticated visitors must only see:

1. Project Header.
2. Project Overview.
3. Key Facts, excluding location-related information.
4. MahaRERA Registration Information.

All other sections must be locked.

### Important frontend requirements

For public visitors:

- Do not render restricted section contents.
- Do not fetch restricted section data from protected APIs.
- Do not include restricted information in initial page payloads.
- Do not expose restricted content through hidden HTML.
- Do not expose restricted data in JavaScript variables or frontend state.
- Do not expose restricted information in page source.
- Do not expose restricted data through publicly accessible API endpoints.

Use a secure backend authorization mechanism.

CSS blur, overlays, opacity, disabled controls, and `display:none` are NOT acceptable security mechanisms.

### Locked sections

All restricted sections must visually indicate that access is restricted.

Use a consistent lock design similar to the existing **Final Recommendation** section.

Requirements:

- Lock icon.
- Restricted section title.
- Consistent visual styling.
- Login/access message where appropriate.
- No restricted section content rendered behind the lock.
- No accidental disclosure through tooltips, previews, or metadata.

The sidebar must follow exactly the same permission rules.

Public users should see locked section names in the left navigation, but must not be able to access their contents.

When clicking a locked section, display an appropriate access-required message or login prompt.

Do not redirect users unexpectedly.

## 3.2 Sales Agent Access

After successful login with the Sales Agent role:

- Display the complete project.
- Unlock all due diligence sections.
- Show the complete left sidebar.
- Allow viewing all project information.
- Allow viewing documents and reports according to assigned permissions.
- Allow access to the sales CRM.
- Allow access to assigned buyers and leads.

Sales Agents must not automatically receive administrator privileges.

Sales Agents must not be able to:
- Manage administrator accounts.
- Change system-wide configurations.
- Change role permissions.
- Delete projects.
- Modify protected system settings.
- Access other agents' restricted customer records unless explicitly authorized.

### Remove enquiry section

Completely remove the existing **"Enquire About This Project"** section for:

- Sales Agent.
- Administrator.

Do not merely hide it using CSS.

Remove the associated rendering, unnecessary API requests, and frontend state for these roles.

For public visitors, retain the existing enquiry functionality only if it is part of the intended public lead-capture workflow. Connect it to the CRM if applicable.

## 3.3 Administrator Access

Administrators must have:

- Full project visibility.
- Full project editing capabilities.
- Full access to all due diligence sections.
- Full access to CRM.
- Full access to all buyers and leads.
- Full access to Sales Agent management.
- Full access to user management.
- Full access to system configuration.
- Full access to reports and analytics.

Administrators must be able to edit and save all supported project information.

Ensure that changes are persisted in the database and reflected correctly across the application.

Implement appropriate validation, audit logging, and error handling.

---

# 4. Administrator Dashboard

After an Administrator logs in, redirect them to a dedicated **Admin Dashboard** instead of directly opening the public project page.

Create a professional dashboard using the existing application design system.

## 4.1 Dashboard Overview

Display summary cards for:

- Total Projects.
- Published Projects.
- Draft Projects.
- Total Buyers.
- Total Leads.
- New Leads.
- Active Leads.
- Follow-ups Due.
- Site Visits Scheduled.
- Negotiations in Progress.
- Successful Closures.
- Lost Leads.

Each card should display actual database-backed values.

Where appropriate, clicking a card should navigate to the corresponding filtered list.

## 4.2 Dashboard Navigation

Create or enhance the administrator sidebar with the following navigation:

1. Dashboard
2. Projects
3. Buyers / Customers
4. Leads
5. Kanban Board
6. Follow-ups
7. Site Visits
8. Negotiations
9. Documentation & Closing
10. Sales Agents
11. Reports & Analytics
12. Notifications
13. Settings
14. User Management

Avoid creating duplicate modules if equivalent functionality already exists.

---

# 5. Buyer and Customer Management (CRM)

Build a complete CRM module for managing buyers and customers.

## 5.1 Buyer Management

Administrators should be able to:

- Add a buyer.
- Edit buyer details.
- View buyer profiles.
- Search buyers.
- Filter buyers.
- Assign buyers to Sales Agents.
- Assign buyers to projects.
- View lead history.
- View interaction history.
- View follow-up history.
- View site visit history.
- View negotiation history.
- View closing status.

### Suggested buyer information

- Full Name.
- Mobile Number.
- Email Address.
- WhatsApp Number.
- Preferred Location.
- Preferred Project.
- Preferred Property Type.
- Budget Range.
- Purchase Purpose.
- Funding Preference.
- Lead Source.
- Assigned Sales Agent.
- Current Lead Status.
- Notes.
- Created Date.
- Last Contact Date.
- Next Follow-up Date.

Use appropriate validation and protect personal information.

Avoid collecting unnecessary sensitive personal information.

## 5.2 Lead Management

Create a dedicated Leads module.

Display:

- All Leads.
- New Leads.
- Active Leads.
- Follow-up Leads.
- Site Visit Leads.
- Negotiation Leads.
- Converted Leads.
- Lost Leads.

Support:

- Search.
- Filters.
- Sorting.
- Pagination.
- Date ranges.
- Sales Agent filters.
- Project filters.
- Lead source filters.
- Status filters.

Provide a detailed lead profile with its complete interaction history.

---

# 6. Kanban Sales Pipeline

Implement a fully functional drag-and-drop Kanban board.

Use the following exact sales pipeline:

**New Lead → Contacted → Follow-Up → Site Visit Scheduled → Negotiation / Offer → Documentation & Closing**

The Kanban board must support moving leads between stages.

## 6.1 Kanban Columns

### Column 1: New Lead

Display newly created or uncontacted leads.

### Column 2: Contacted

Display leads that have been contacted by a Sales Agent.

Store:
- Contact date.
- Contact method.
- Contact outcome.
- Agent notes.

### Column 3: Follow-Up

Display leads requiring further communication.

Every follow-up must support:

- Follow-up date.
- Follow-up time.
- Follow-up notes.
- Follow-up type.
- Assigned Sales Agent.
- Follow-up status.

Provide follow-up reminders and overdue indicators.

A lead can have multiple follow-up records. Do not overwrite historical notes.

### Column 4: Site Visit Scheduled

Store:
- Project.
- Visit date.
- Visit time.
- Buyer details.
- Assigned Sales Agent.
- Visit status.
- Feedback.
- Additional notes.

Support statuses such as:

- Scheduled.
- Completed.
- Rescheduled.
- Cancelled.

### Column 5: Negotiation / Offer

Track:
- Offered price.
- Buyer's expected price.
- Negotiation notes.
- Offer status.
- Last negotiation date.
- Assigned Sales Agent.

### Column 6: Documentation & Closing

Track:
- Required documents.
- Document submission status.
- Verification status.
- Booking status.
- Agreement status.
- Payment status, where relevant.
- Expected closing date.
- Actual closing date.

Also support terminal outcomes:

- Won / Closed.
- Lost.
- On Hold.

These should be tracked separately from active pipeline stages or through clearly defined terminal statuses.

## 6.2 Kanban Card Design

Each card should display:

- Buyer name.
- Contact number, subject to permissions.
- Interested project.
- Budget.
- Lead source.
- Assigned Sales Agent.
- Last interaction.
- Next follow-up.
- Priority.
- Days in current stage.

Clicking a card should open the complete lead profile.

## 6.3 Drag-and-Drop Requirements

- Drag leads between stages.
- Persist changes to the backend.
- Validate allowed stage transitions.
- Show loading feedback.
- Handle failed updates.
- Restore the previous position if the backend rejects a change.
- Record status history.
- Record who changed the status and when.

Do not rely on frontend-only Kanban state.

## 6.4 Lead Activity Timeline

Maintain a chronological timeline of:

- Lead creation.
- Contact attempts.
- Follow-up notes.
- Status changes.
- Site visits.
- Offers.
- Document updates.
- Closing activities.

Preserve historical activity records.

---

# 7. Sales Agent Dashboard

Provide a dedicated Sales Agent dashboard after login.

Display:

- My Assigned Leads.
- New Leads.
- Active Leads.
- Follow-ups Due Today.
- Overdue Follow-ups.
- Upcoming Site Visits.
- Negotiations.
- Successful Closures.

Sales Agents should see their own assigned leads by default.

Administrators may assign or reassign leads.

Implement role-aware data filtering on the backend.

Do not trust frontend filters for enforcing access control.

---

# 8. Project Management

Enhance the existing project management module.

Administrators should be able to:

- Add projects.
- Edit projects.
- Publish/unpublish projects.
- Manage project overview.
- Manage key facts.
- Manage location information.
- Manage MahaRERA details.
- Manage legal analysis.
- Manage financial analysis.
- Manage construction analysis.
- Manage developer analysis.
- Manage project documents.
- Manage risk analysis.
- Manage final recommendations.

Provide appropriate form validation and save feedback.

Preserve the existing project data and relationships.

---

# 9. SEO, AEO, GEO, LLMO, SXO and VSO Optimization

Implement a comprehensive search visibility strategy for public project pages.

The application should be optimized for:

- SEO – Search Engine Optimization.
- AEO – Answer Engine Optimization.
- GEO – Generative Engine Optimization.
- LLMO – Large Language Model Optimization.
- SXO – Search Experience Optimization.
- VSO – Voice Search Optimization.

These are complementary optimization practices, not guaranteed ranking mechanisms.

## 9.1 Technical SEO

Implement:

- Unique page titles.
- Unique meta descriptions.
- Canonical URLs.
- Logical heading hierarchy.
- Clean URLs.
- Image alt text.
- Internal linking.
- Mobile-friendly layouts.
- Fast loading.
- Appropriate indexing directives.
- Open Graph metadata.
- Social sharing metadata.
- Breadcrumb navigation where appropriate.

Avoid duplicate metadata across project pages.

## 9.2 Sitemap.xml

Create a dynamically generated sitemap.xml.

Requirements:

- Include eligible public project pages.
- Include public informational pages.
- Exclude private dashboards.
- Exclude admin routes.
- Exclude login and authentication routes.
- Exclude restricted internal pages.
- Exclude unpublished projects.
- Use canonical URLs.
- Update sitemap entries when projects are published, modified, or unpublished.
- Use accurate last-modified dates.

Do not include private or protected URLs merely because they exist.

## 9.3 Robots.txt

Create or update robots.txt.

Requirements:

- Allow crawling of intended public pages.
- Restrict crawling of private dashboard routes.
- Restrict unnecessary internal routes.
- Reference the correct sitemap URL.

Important: robots.txt is not an access-control mechanism. Protected information must remain inaccessible through backend authorization.

## 9.4 llms.txt

Create a valid llms.txt file at the application root.

Use it to provide a concise guide to the public information available on the website.

Include:
- Website identity.
- Public project information.
- Public project listing.
- MahaRERA-related public information.
- Public FAQs.
- Relevant public documentation.

Only reference information that is genuinely public.

Do not expose restricted due diligence reports, customer data, private documents, or internal analysis.

## 9.5 Schema Markup (JSON-LD)

Implement appropriate structured data using JSON-LD.

Evaluate and implement relevant types such as:

- Organization.
- WebSite.
- WebPage.
- BreadcrumbList.
- RealEstateListing, only where supported by the applicable schema vocabulary.
- Residence, Apartment, or other suitable property-related types where applicable.
- FAQPage only for genuine visible FAQs that qualify under applicable search engine guidelines.

Use accurate, verified project information.

Do not fabricate:
- Prices.
- Ratings.
- Reviews.
- Availability.
- Property details.
- Registration information.
- Developer information.

Ensure JSON-LD reflects the actual visible public page content.

Validate structured data after implementation.

## 9.6 AEO – Answer Engine Optimization

Create content that directly answers relevant user questions.

Examples:

- What is the MahaRERA registration number?
- What is the project overview?
- What type of property is available?
- What is the project status?
- Who is the developer?
- What public registration information is available?

Use:
- Clear headings.
- Concise answers.
- Question-based headings.
- Structured project facts.
- Accurate terminology.
- Relevant FAQs.

Do not expose restricted information in public answer sections.

## 9.7 GEO and LLMO

Make publicly available project information understandable to search engines and AI systems.

Requirements:

- Clear project identity.
- Consistent project naming.
- Accurate factual descriptions.
- Structured public project information.
- Consistent entity references.
- Clear source attribution where applicable.
- Crawlable public content.
- Updated public documentation.

Never generate unsupported claims or misleading promotional content.

Do not assume that creating llms.txt guarantees inclusion in AI search systems.

## 9.8 SXO – Search Experience Optimization

Improve the experience after users arrive from search engines.

Implement:

- Fast-loading project pages.
- Clear project summaries.
- Easy navigation.
- Responsive design.
- Accessible controls.
- Clear calls to action.
- Relevant internal links.
- Helpful public FAQs.
- Useful page titles and descriptions.

Public visitors should understand what the project is without exposing restricted due diligence information.

## 9.9 VSO – Voice Search Optimization

Optimize public content for conversational queries.

Use natural question-and-answer formats, concise responses, meaningful headings, and accurate structured information.

Do not add artificial keyword stuffing.

## 9.10 Search indexing and access control

Ensure search engines cannot index:

- Admin dashboards.
- Sales Agent dashboards.
- Customer records.
- CRM data.
- Private documents.
- Restricted due diligence reports.
- Internal APIs.

Use authentication, authorization, and appropriate noindex controls.

Remember that noindex and robots.txt are not substitutes for backend security.

---

# 10. Frontend Performance Optimization – Critical Priority

The current application loads very slowly.

Additionally, zooming in or out appears to trigger repeated rendering and makes the page slow.

Investigate and resolve this issue.

Do not apply superficial fixes without identifying the actual root cause.

## 10.1 Performance investigation

Inspect:

- Component rendering frequency.
- React component re-rendering, if React is used.
- State management.
- Global state updates.
- Event listeners.
- Resize listeners.
- Zoom-related events.
- Window resize handling.
- Expensive calculations.
- Large DOM trees.
- Image loading.
- API request frequency.
- Unnecessary API calls.
- Heavy charts and visualizations.
- PDF/document viewers.
- Large tables.
- Memory consumption.
- Bundle size.

Use browser performance profiling and available framework profiling tools.

## 10.2 Resolve zoom-related rendering

Determine why browser zoom or viewport changes cause repeated rendering.

Investigate:

- ResizeObserver callbacks.
- Window resize listeners.
- Responsive layout state updates.
- JavaScript-driven zoom calculations.
- Components subscribing to global dimensions.
- Expensive effects triggered by width or height changes.
- Duplicate event listeners.
- Repeated API requests caused by resize events.

Implement the appropriate fixes:

1. Remove unnecessary resize listeners.
2. Avoid updating global application state for insignificant dimension changes.
3. Use CSS media queries for responsive layouts wherever possible.
4. Debounce or throttle genuinely necessary resize calculations.
5. Prevent unnecessary component re-renders.
6. Memoize expensive calculations where appropriate.
7. Use stable component props and callbacks.
8. Clean up event listeners and observers.
9. Prevent duplicate API calls.
10. Avoid remounting the complete application during viewport changes.

Important: Browser zoom may legitimately change viewport dimensions and trigger some responsive updates. The objective is to prevent expensive or unnecessary work, not to suppress legitimate responsive behavior.

## 10.3 Loading optimization

Implement appropriate optimizations:

- Lazy loading.
- Code splitting.
- Route-level splitting.
- Image optimization.
- API response optimization.
- Pagination.
- Caching.
- Reduced JavaScript execution.
- Deferred loading of noncritical components.
- Virtualization for large lists where appropriate.

For public users, load only the public data needed for the initial view.

For Sales Agents and Administrators, load restricted modules on demand instead of fetching every module at initial page load.

## 10.4 Image and document optimization

- Use optimized image formats where appropriate.
- Provide appropriate image dimensions.
- Avoid loading full-resolution images unnecessarily.
- Lazy-load below-the-fold images.
- Avoid loading restricted documents for unauthorized users.
- Load PDF viewers only when required.
- Prevent unnecessary reinitialization of document viewers.

## 10.5 Performance measurement

Capture baseline and post-implementation metrics.

Measure:

- Initial page load time.
- Time to First Byte.
- First Contentful Paint.
- Largest Contentful Paint.
- Interaction to Next Paint.
- Cumulative Layout Shift.
- JavaScript execution time.
- API response times.
- Component render counts.
- Memory usage.
- Network requests during zoom operations.

Target good Core Web Vitals:

- LCP: 2.5 seconds or less.
- INP: 200 milliseconds or less.
- CLS: 0.1 or less.

Treat these as performance targets under appropriate test conditions, not guaranteed outcomes.

Document before-and-after results.

---

# 11. Database and Backend Requirements

Inspect the existing database before creating new tables.

Reuse existing tables and relationships wherever possible.

Where necessary, introduce carefully designed tables for:

- Buyers.
- Leads.
- Lead assignments.
- Lead stage history.
- Follow-up activities.
- Site visits.
- Negotiation records.
- Closing records.
- Customer activity timeline.
- Sales agent assignments.
- Audit logs.

Use proper:

- Primary keys.
- Foreign keys.
- Indexes.
- Unique constraints.
- Timestamps.
- Status fields.
- Soft deletion where appropriate.
- Transaction management.

Maintain data integrity.

Create reversible migrations.

Do not delete existing project or customer data.

## API requirements

Implement or enhance APIs for:

- Role-based project access.
- Public project information.
- Admin dashboard metrics.
- Buyer CRUD.
- Lead CRUD.
- Lead assignments.
- Kanban stage updates.
- Follow-up creation and history.
- Site visit management.
- Negotiation management.
- Closing management.
- Project editing.
- Sales Agent dashboard.
- Reports and analytics.

All protected endpoints must enforce permissions server-side.

---

# 12. Audit Logging and Notifications

Record important activities:

- Buyer created.
- Lead created.
- Lead assigned.
- Lead status changed.
- Follow-up created.
- Follow-up completed.
- Site visit scheduled.
- Negotiation updated.
- Documentation updated.
- Deal closed.
- Project information edited.
- User permissions changed.

Each audit entry should contain:

- User ID.
- Action.
- Related record.
- Timestamp.
- Previous value where appropriate.
- New value where appropriate.

Implement notifications for:

- New lead assignments.
- Follow-ups due.
- Overdue follow-ups.
- Upcoming site visits.
- Negotiation updates.
- Documentation deadlines.

Do not expose sensitive customer information through notifications to unauthorized users.

---

# 13. UI/UX Requirements

Follow the existing application's design language.

The new interface must look professional and suitable for a real estate due diligence and sales management platform.

Requirements:

- Consistent sidebar.
- Clear navigation hierarchy.
- Professional dashboard cards.
- Responsive Kanban board.
- Readable tables.
- Consistent status badges.
- Accessible forms.
- Proper loading states.
- Empty states.
- Error messages.
- Confirmation dialogs for important actions.

Avoid unnecessary visual redesigns.

Ensure public, Sales Agent, and Admin views are clearly differentiated.

---

# 14. Mandatory Multi-Agent Execution

Use specialist agents to work in parallel where appropriate.

### Agent 1 – Project Architect
Owns discovery, architecture, task allocation, and integration.

### Agent 2 – RBAC and Security Engineer
Owns public/Sales Agent/Admin access restrictions and API security.

### Agent 3 – Frontend Developer
Owns role-specific rendering, sidebar, dashboards, and user interfaces.

### Agent 4 – Backend Developer
Owns APIs, business logic, authentication, and permissions.

### Agent 5 – Database Engineer
Owns CRM schema, migrations, indexes, and data integrity.

### Agent 6 – CRM Developer
Owns buyers, leads, Kanban, follow-ups, site visits, and closing workflows.

### Agent 7 – SEO/AEO/GEO/LLMO Specialist
Owns metadata, structured data, sitemap, robots.txt, llms.txt, and search visibility.

### Agent 8 – Performance Engineer
Owns slow-loading investigation, zoom-related rendering, API optimization, and performance testing.

### Agent 9 – QA Engineer
Owns functional, regression, security, and integration testing.

### Agent 10 – Code Review Agent
Reviews the final implementation and identifies architectural, security, and maintainability issues.

### Agent 11 – Documentation Agent
Updates technical documentation, setup instructions, and release notes.

The Project Architect must coordinate all agents and resolve conflicting implementation decisions.

Frontend and backend agents must agree on API contracts before integration.

---

# 15. Mandatory Acceptance Criteria

The implementation is not complete until all the following requirements are verified.

## Public Visitor

- [ ] Header visible.
- [ ] Overview visible.
- [ ] Key facts visible without location.
- [ ] MahaRERA registration visible.
- [ ] All other sections locked.
- [ ] Sidebar matches the locked sections.
- [ ] Restricted content is not rendered.
- [ ] Restricted data is not returned by public APIs.
- [ ] Restricted information is not exposed in page source or frontend state.

## Sales Agent

- [ ] Login works.
- [ ] Complete project information visible.
- [ ] All authorized sidebar sections unlocked.
- [ ] CRM accessible.
- [ ] Assigned leads accessible.
- [ ] Sales Agent dashboard available.
- [ ] Admin-only functions inaccessible.
- [ ] Enquire About This Project section removed.

## Administrator

- [ ] Admin login redirects to Admin Dashboard.
- [ ] Full project access.
- [ ] All project information editable.
- [ ] Buyer management available.
- [ ] Lead management available.
- [ ] Kanban board functional.
- [ ] Follow-up notes and history saved.
- [ ] Site visits manageable.
- [ ] Negotiations manageable.
- [ ] Documentation and closing manageable.
- [ ] Sales Agent management available.
- [ ] Reports available.
- [ ] Enquire About This Project section removed.

## SEO and Search Visibility

- [ ] Unique page metadata.
- [ ] Canonical URLs.
- [ ] sitemap.xml.
- [ ] robots.txt.
- [ ] llms.txt.
- [ ] JSON-LD structured data.
- [ ] Public-only indexable content.
- [ ] Private dashboard routes protected.
- [ ] No misleading or fabricated structured data.

## Performance

- [ ] Root cause of slow loading identified.
- [ ] Zoom-related rendering issue investigated.
- [ ] Unnecessary rendering reduced.
- [ ] Duplicate API requests eliminated where applicable.
- [ ] Lazy loading implemented where appropriate.
- [ ] Images optimized.
- [ ] Large datasets handled efficiently.
- [ ] Before/after performance measurements documented.

---

# 16. Implementation Rules

These rules are mandatory.

1. Never rebuild the application from scratch.
2. Never assume the database structure.
3. Never remove existing data.
4. Never expose restricted information through frontend code.
5. Never depend on frontend-only authorization.
6. Never break existing project URLs unnecessarily.
7. Never duplicate existing modules.
8. Never make destructive database changes without approval.
9. Never deploy directly to production without authorization.
10. Never claim tests passed without actually running them.
11. Never fabricate performance improvements.
12. Never introduce unnecessary dependencies.
13. Preserve existing coding conventions.
14. Maintain backward compatibility wherever possible.
15. Document every important database, API, and architectural change.

---

# 17. Final Delivery Report

After implementation, provide a complete report containing:

### A. Architecture
- Existing architecture.
- Changes made.
- New modules.
- Updated modules.

### B. Role-Based Access
- Public permissions.
- Sales Agent permissions.
- Administrator permissions.
- API security verification.

### C. CRM
- Database tables.
- Buyer management.
- Lead management.
- Kanban functionality.
- Follow-up management.
- Site visit management.
- Negotiation and closing workflows.

### D. SEO
- Metadata.
- Sitemap.
- Robots.
- llms.txt.
- JSON-LD.
- SEO/AEO/GEO/LLMO/SXO/VSO improvements.

### E. Performance
- Identified root causes.
- Fixes applied.
- Before/after measurements.
- Remaining bottlenecks.

### F. Quality Assurance
- Test cases.
- Test execution results.
- Regression results.
- Security findings.
- Outstanding issues.

### G. Deployment
- Migration instructions.
- Configuration changes.
- Deployment procedure.
- Rollback procedure.

## Final instruction

Work systematically, prioritize security and existing data integrity, and implement the requirements as an integrated product.

Do not stop after producing a plan or UI mockup. Continue through backend implementation, database integration, frontend implementation, testing, and documentation.

If a requirement is ambiguous or could cause data loss or a major architectural change, document the issue and request approval before proceeding.

Deliver a fully integrated, tested, and maintainable application.

