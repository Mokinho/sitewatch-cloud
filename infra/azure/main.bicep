// SiteWatch Cloud on Azure (compiled in CI, not deployed):
//   API (Container App, HTTPS ingress) → Azure Queue Storage → notifier (Container App, scales with queue length via KEDA)
// The same queue runs locally in Azurite (see docker-compose.yml).

@description('Location for all resources')
param location string = resourceGroup().location

@description('Short name used as a prefix')
@minLength(3)
@maxLength(11)
param prefix string = 'sitewatch'

@description('Container image for the .NET API')
param apiImage string = 'ghcr.io/mokinho/sitewatch-api:latest'

@description('Container image for the Node notifier')
param notifierImage string = 'ghcr.io/mokinho/sitewatch-notifier:latest'

@secure()
@description('PostgreSQL connection string')
param databaseUrl string

@secure()
@description('JWT signing key, 32+ characters')
param jwtKey string

@secure()
@description('Shared key the Python checker sends in X-Checker-Key')
param checkerKey string

@description('Dashboard origin allowed by CORS')
param dashboardOrigin string = 'https://mokinho.github.io'

var queueName = 'sitewatch-events'
var storageName = toLower('${prefix}${uniqueString(resourceGroup().id)}')

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefix}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: take(storageName, 24)
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    supportsHttpsTrafficOnly: true
  }
}

resource queueService 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource queue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {
  parent: queueService
  name: queueName
}

var storageConnection = 'DefaultEndpointsProtocol=https;AccountName=${storage.name};AccountKey=${storage.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefix}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

resource api 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${prefix}-api'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: {
        external: true
        targetPort: 8080
        transport: 'auto'
        allowInsecure: false
        corsPolicy: { allowedOrigins: [ dashboardOrigin ] }
      }
      secrets: [
        { name: 'database-url', value: databaseUrl }
        { name: 'jwt-key', value: jwtKey }
        { name: 'checker-key', value: checkerKey }
        { name: 'storage-connection', value: storageConnection }
      ]
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'ASPNETCORE_ENVIRONMENT', value: 'Production' }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'Jwt__Key', secretRef: 'jwt-key' }
            { name: 'Checker__Key', secretRef: 'checker-key' }
            { name: 'Cors__Origins', value: dashboardOrigin }
            { name: 'Events__Provider', value: 'azurequeue' }
            { name: 'Events__AzureConnectionString', secretRef: 'storage-connection' }
            { name: 'Events__QueueName', value: queueName }
          ]
          probes: [
            { type: 'Liveness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 30 }
            { type: 'Readiness', httpGet: { path: '/health', port: 8080 }, periodSeconds: 10 }
          ]
        }
      ]
      // Scale to zero when idle keeps the bill near nothing.
      scale: { minReplicas: 0, maxReplicas: 2 }
    }
  }
}

resource notifier 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${prefix}-notifier'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      secrets: [
        { name: 'storage-connection', value: storageConnection }
      ]
    }
    template: {
      containers: [
        {
          name: 'notifier'
          image: notifierImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'AZURE_QUEUE_CONNECTION', secretRef: 'storage-connection' }
            { name: 'AZURE_QUEUE_NAME', value: queueName }
            { name: 'CORS_ORIGINS', value: dashboardOrigin }
          ]
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 2
        rules: [
          {
            name: 'queue-length'
            azureQueue: {
              queueName: queueName
              queueLength: 5
              auth: [ { secretRef: 'storage-connection', triggerParameter: 'connection' } ]
            }
          }
        ]
      }
    }
  }
}

output apiUrl string = 'https://${api.properties.configuration.ingress.fqdn}'
output queueName string = queue.name
