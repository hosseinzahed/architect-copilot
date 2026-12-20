# Tier guide

Each node has exactly one `tier`. The tier sets the node's vertical band: application tiers on top,
then data and storage, then security, then operations. Choose the tier by the service's **role**, not
by what it connects to. Adapted from archiverge's tier guide (MIT).

| Band | Tiers |
|---|---|
| Application (top) | `client`, `edge`, `compute`, `integration`, `ai` |
| Data | `data`, `storage` |
| Security | `security` |
| Operations (bottom) | `monitoring`, `observability`, `devops`, `support` |

## `client`
External actors and systems that originate requests: users, browsers, mobile apps, devices, partner
systems, on-premises systems calling in.
- Mistakes: putting a CDN here (`edge`); putting users in `compute`.

## `edge`
The first managed hop: global routing, TLS termination, WAF, DNS, CDN, API gateways, load balancers,
firewalls, private endpoints, VPN and ExpressRoute gateways.
- Azure: Front Door, Application Gateway, API Management, Load Balancer, Traffic Manager, CDN, Azure
  Firewall, DDoS Protection, Private Endpoint. AWS (generic): CloudFront, ALB, API Gateway.
- Mistakes: putting a WAF in `security` (it is on the request path); putting API Management in `compute`.

## `compute`
Where application code runs: app platforms, containers, functions, VMs, Kubernetes.
- Azure: App Service, Functions, Container Apps, AKS, VMs, VM Scale Sets, Static Web Apps.
- Mistakes: putting databases here; splitting one app into one node per route.

## `integration`
Asynchronous messaging, event routing and workflow orchestration.
- Azure: Service Bus, Event Hubs, Event Grid, Logic Apps, SignalR. Generic: Kafka, RabbitMQ, SQS.
- Mistakes: putting Logic Apps in `compute`; merging the event source and sink into one node.

## `ai`
AI, search and analytics: model endpoints, search indexes, ML workspaces, data movement and analytics.
- Azure: Azure OpenAI, AI Foundry, AI Search, Machine Learning, Data Factory, Synapse, Databricks,
  Stream Analytics, Power BI, Data Explorer.
- Mistakes: putting AI Search in `data`; putting Data Factory in `integration`.

## `data`
Persistent structured or queryable state: relational, document, key-value, caches.
- Azure: SQL Database, Cosmos DB, PostgreSQL, MySQL, Azure Cache for Redis.
- Mistakes: putting Event Hubs here (`integration`); putting Key Vault here (`security`); putting
  Blob Storage here when it is object storage (`storage`).

## `storage`
Object, file, lake, disk and archive storage.
- Azure: Storage accounts, Blob, Files, Queue and Table storage, Data Lake, Managed Disks, NetApp Files.

## `security`
Identity, secrets, posture and governance.
- Azure: Microsoft Entra ID, Managed Identity, Key Vault, Defender for Cloud, Sentinel, Azure Policy,
  Purview, App Configuration.
- Mistakes: putting a WAF here (`edge`).

## `monitoring`
Platform observability: metrics, logs, traces, alerts, dashboards.
- Azure: Azure Monitor, Application Insights, Log Analytics, Managed Grafana, Managed Prometheus.

## `observability`
Third-party or cross-cloud observability: Datadog, New Relic, Splunk, Grafana Cloud, OpenTelemetry
collectors.

## `devops`
Source control, CI/CD, registries, testing and migration tooling: GitHub, Azure DevOps, Container
Registry, Load Testing, Chaos Studio.

## `support`
Operational support outside the request path: backup, site recovery, automation, Bastion, Advisor,
Service Health, cost management.

## Rules of thumb

- One tier per node, never invented. Place by role, not by SKU.
- Order the `nodes` array by flow; within a band, earlier nodes render first.
- Avoid tier-skipping edges unless real. Use groups, not tier changes, to declutter.
