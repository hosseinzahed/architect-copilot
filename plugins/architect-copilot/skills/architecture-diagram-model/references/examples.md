# Worked examples

Each example is a complete `diagram` argument for `architect_render_diagram`. They are validated by
the repository's unit tests (no unknown icons, no structural failures). Adapted from archiverge's
examples (MIT) and extended with providers, groups and properties.

## 1. Web application on Azure

Prompt: "Design a web app on Azure with sign-in, a relational database and monitoring."

```json
{
  "title": "Web application",
  "nodes": [
    { "id": "user", "label": "User", "provider": "generic", "iconId": "user", "tier": "client" },
    { "id": "fd", "label": "Front Door + WAF", "provider": "azure", "service": "Azure Front Door", "iconId": "front-door", "tier": "edge", "properties": { "sku": "Premium", "waf": "Prevention" } },
    { "id": "app", "label": "Web App", "provider": "azure", "service": "Azure App Service", "iconId": "app-service", "tier": "compute", "properties": { "sku": "P1v3", "zones": "1,2,3", "identity": "system-assigned" } },
    { "id": "pe", "label": "Private Endpoint", "provider": "azure", "service": "Azure Private Endpoint", "iconId": "private-endpoint", "tier": "edge" },
    { "id": "sql", "label": "SQL Database", "provider": "azure", "service": "Azure SQL Database", "iconId": "sql-database", "tier": "data", "properties": { "sku": "GP_Gen5_2", "redundancy": "zone-redundant", "publicNetworkAccess": "disabled" } },
    { "id": "entra", "label": "Entra ID", "provider": "azure", "service": "Microsoft Entra ID", "iconId": "entra-id", "tier": "security" },
    { "id": "kv", "label": "Key Vault", "provider": "azure", "service": "Azure Key Vault", "iconId": "key-vault", "tier": "security" },
    { "id": "ai", "label": "App Insights", "provider": "azure", "service": "Application Insights", "iconId": "app-insights", "tier": "monitoring" },
    { "id": "law", "label": "Log Analytics", "provider": "azure", "service": "Azure Log Analytics", "iconId": "log-analytics", "tier": "monitoring" },
    { "id": "repo", "label": "GitHub", "provider": "generic", "service": "GitHub", "iconId": "code-repository", "tier": "devops" }
  ],
  "connections": [
    { "from": "user", "to": "fd", "label": "HTTPS" },
    { "from": "fd", "to": "app", "label": "Protected HTTPS" },
    { "from": "user", "to": "entra", "label": "Sign-in" },
    { "from": "app", "to": "pe" },
    { "from": "pe", "to": "sql", "label": "TDS" },
    { "from": "app", "to": "kv", "label": "Secrets" },
    { "from": "app", "to": "ai", "label": "Telemetry" },
    { "from": "ai", "to": "law" },
    { "from": "repo", "to": "app", "label": "CI/CD" }
  ],
  "groups": [{ "id": "app-vnet", "label": "vnet-web-prod", "type": "vnet", "children": ["app", "pe", "sql"] }]
}
```

## 2. Event-driven order processing on Azure

Prompt: "Order ingestion API, asynchronous processing and a read model."

```json
{
  "title": "Event-driven orders",
  "nodes": [
    { "id": "client", "label": "Client App", "provider": "generic", "iconId": "browser", "tier": "client" },
    { "id": "apim", "label": "API Management", "provider": "azure", "service": "Azure API Management", "iconId": "api-management", "tier": "edge" },
    { "id": "ingest", "label": "Order API", "provider": "azure", "service": "Azure Container Apps", "iconId": "container-apps", "tier": "compute" },
    { "id": "bus", "label": "Orders Topic", "provider": "azure", "service": "Azure Service Bus", "iconId": "service-bus", "tier": "integration", "properties": { "sku": "Premium" } },
    { "id": "worker", "label": "Order Processor", "provider": "azure", "service": "Azure Container Apps", "iconId": "container-apps", "tier": "compute" },
    { "id": "events", "label": "Domain Events", "provider": "azure", "service": "Azure Event Grid", "iconId": "event-grid", "tier": "integration" },
    { "id": "proj", "label": "Read Model Worker", "provider": "azure", "service": "Azure Functions", "iconId": "functions", "tier": "compute" },
    { "id": "cosmos", "label": "Order Store", "provider": "azure", "service": "Azure Cosmos DB", "iconId": "cosmos-db", "tier": "data", "properties": { "redundancy": "zone-redundant" } },
    { "id": "redis", "label": "Read Cache", "provider": "azure", "service": "Azure Cache for Redis", "iconId": "redis", "tier": "data" },
    { "id": "mi", "label": "Managed Identity", "provider": "azure", "service": "Azure Managed Identity", "iconId": "managed-identity", "tier": "security" },
    { "id": "mon", "label": "Azure Monitor", "provider": "azure", "service": "Azure Monitor", "iconId": "monitor", "tier": "monitoring" },
    { "id": "repo", "label": "GitHub", "provider": "generic", "service": "GitHub", "iconId": "code-repository", "tier": "devops" }
  ],
  "connections": [
    { "from": "client", "to": "apim", "label": "HTTPS" },
    { "from": "apim", "to": "ingest" },
    { "from": "ingest", "to": "bus", "label": "Publish" },
    { "from": "bus", "to": "worker", "label": "Subscribe" },
    { "from": "worker", "to": "cosmos", "label": "Write" },
    { "from": "worker", "to": "events", "label": "Emit" },
    { "from": "events", "to": "proj", "label": "Subscribe" },
    { "from": "proj", "to": "redis", "label": "Project" },
    { "from": "worker", "to": "mon", "label": "Telemetry" },
    { "from": "repo", "to": "ingest", "label": "CI/CD" }
  ],
  "groups": [{ "id": "rg", "label": "rg-orders-prod", "type": "resource-group", "children": ["ingest", "bus", "worker", "events", "proj", "cosmos", "redis"] }]
}
```

## 3. Retrieval-augmented generation (RAG) on Azure

Prompt: "Chat over our documents with vector search and observability."

```json
{
  "title": "RAG chat",
  "nodes": [
    { "id": "user", "label": "User", "provider": "generic", "iconId": "user", "tier": "client" },
    { "id": "fd", "label": "Front Door", "provider": "azure", "service": "Azure Front Door", "iconId": "front-door", "tier": "edge" },
    { "id": "chat", "label": "Chat API", "provider": "azure", "service": "Azure App Service", "iconId": "app-service", "tier": "compute" },
    { "id": "ingest", "label": "Doc Ingestion", "provider": "azure", "service": "Azure Functions", "iconId": "functions", "tier": "compute" },
    { "id": "blob", "label": "Documents", "provider": "azure", "service": "Azure Blob Storage", "iconId": "blob-storage", "tier": "storage" },
    { "id": "search", "label": "Vector Index", "provider": "azure", "service": "Azure AI Search", "iconId": "ai-search", "tier": "ai" },
    { "id": "openai", "label": "Chat + Embeddings", "provider": "azure", "service": "Azure OpenAI Service", "iconId": "openai", "tier": "ai" },
    { "id": "safety", "label": "Content Safety", "provider": "azure", "service": "Azure AI Content Safety", "iconId": "content-safety", "tier": "security" },
    { "id": "kv", "label": "Key Vault", "provider": "azure", "service": "Azure Key Vault", "iconId": "key-vault", "tier": "security" },
    { "id": "mon", "label": "App Insights", "provider": "azure", "service": "Application Insights", "iconId": "app-insights", "tier": "monitoring" },
    { "id": "repo", "label": "GitHub", "provider": "generic", "service": "GitHub", "iconId": "code-repository", "tier": "devops" }
  ],
  "connections": [
    { "from": "user", "to": "fd", "label": "HTTPS" },
    { "from": "fd", "to": "chat" },
    { "from": "chat", "to": "search", "label": "Retrieve" },
    { "from": "chat", "to": "openai", "label": "Generate" },
    { "from": "chat", "to": "safety", "label": "Moderate" },
    { "from": "blob", "to": "ingest", "label": "On upload" },
    { "from": "ingest", "to": "openai", "label": "Embed" },
    { "from": "ingest", "to": "search", "label": "Index" },
    { "from": "chat", "to": "kv", "label": "Secrets" },
    { "from": "chat", "to": "mon", "label": "Telemetry" },
    { "from": "repo", "to": "chat", "label": "CI/CD" }
  ],
  "groups": [{ "id": "vnet", "label": "vnet-rag-prod", "type": "vnet", "children": ["chat", "ingest", "blob", "search", "openai"] }]
}
```

## 4. A platform without a provider pack (AWS)

Prompt: "Serverless image pipeline on AWS." There is no AWS pack in v1: use `service` names with
generic icons, generic group types and say that deep AWS support is not available yet.

```json
{
  "title": "Image pipeline (AWS)",
  "nodes": [
    { "id": "users", "label": "Users", "provider": "generic", "iconId": "users", "tier": "client" },
    { "id": "cdn", "label": "CloudFront", "provider": "generic", "service": "Amazon CloudFront", "iconId": "gateway", "tier": "edge" },
    { "id": "upload", "label": "Upload API", "provider": "generic", "service": "Amazon API Gateway", "iconId": "api", "tier": "edge" },
    { "id": "fn", "label": "Resize Function", "provider": "generic", "service": "AWS Lambda", "iconId": "function", "tier": "compute" },
    { "id": "queue", "label": "Jobs Queue", "provider": "generic", "service": "Amazon SQS", "iconId": "queue", "tier": "integration" },
    { "id": "bucket", "label": "Images", "provider": "generic", "service": "Amazon S3", "iconId": "storage", "tier": "storage" },
    { "id": "table", "label": "Metadata", "provider": "generic", "service": "Amazon DynamoDB", "iconId": "database", "tier": "data" },
    { "id": "idp", "label": "Cognito", "provider": "generic", "service": "Amazon Cognito", "iconId": "identity", "tier": "security" },
    { "id": "logs", "label": "CloudWatch", "provider": "generic", "service": "Amazon CloudWatch", "iconId": "monitoring", "tier": "monitoring" },
    { "id": "repo", "label": "GitHub", "provider": "generic", "service": "GitHub", "iconId": "code-repository", "tier": "devops" }
  ],
  "connections": [
    { "from": "users", "to": "upload", "label": "HTTPS" },
    { "from": "users", "to": "cdn", "label": "Download" },
    { "from": "users", "to": "idp", "label": "Sign-in" },
    { "from": "upload", "to": "queue", "label": "Enqueue" },
    { "from": "queue", "to": "fn", "label": "Trigger" },
    { "from": "fn", "to": "bucket", "label": "Write" },
    { "from": "fn", "to": "table", "label": "Metadata" },
    { "from": "cdn", "to": "bucket" },
    { "from": "fn", "to": "logs", "label": "Logs" },
    { "from": "repo", "to": "fn", "label": "CI/CD" }
  ],
  "groups": [{ "id": "region", "label": "eu-west-1", "type": "region", "children": ["upload", "fn", "queue", "bucket", "table"] }]
}
```

## Patch example

Replace App Service with Container Apps in example 1 and add a Redis cache:

```json
[
  { "op": "update_node", "id": "app", "node": { "label": "Web API", "service": "Azure Container Apps", "iconId": "container-apps", "properties": { "zones": "1,2,3", "identity": "system-assigned" } } },
  { "op": "add_node", "node": { "id": "redis", "label": "Session Cache", "provider": "azure", "service": "Azure Cache for Redis", "iconId": "redis", "tier": "data" } },
  { "op": "add_connection", "connection": { "from": "app", "to": "redis", "label": "Cache" } },
  { "op": "update_group", "id": "app-vnet", "group": { "children": ["app", "pe", "sql", "redis"] } }
]
```
