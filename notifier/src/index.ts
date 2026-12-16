import { channelsFromEnv } from './channels.js'
import { Dispatcher } from './dispatcher.js'
import { consumeAzureQueue, consumeSqs, type Consumer } from './queues.js'
import { createNotifierServer } from './server.js'

const env = process.env
const port = Number(env.PORT || 8090)
const secret = env.WEBHOOK_SECRET || ''
if (!secret) console.warn('[notifier] WEBHOOK_SECRET is not set: every webhook will be rejected')

const dispatcher = new Dispatcher(channelsFromEnv(env))
const server = createNotifierServer(dispatcher, {
  secret,
  origins: (env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
})

const consumers: Consumer[] = []
if (env.SQS_QUEUE_URL) consumers.push(consumeSqs(dispatcher, env.SQS_QUEUE_URL, env.SQS_ENDPOINT))
if (env.AZURE_QUEUE_CONNECTION) consumers.push(consumeAzureQueue(dispatcher, env.AZURE_QUEUE_CONNECTION, env.AZURE_QUEUE_NAME || 'sitewatch-events'))

server.listen(port, () => {
  console.log(`[notifier] listening on :${port}; channels: ${dispatcher.channelNames.join(', ')}; queues: ${consumers.map((c) => c.name).join(', ') || 'none'}`)
})

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    consumers.forEach((c) => c.stop())
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
  })
}
