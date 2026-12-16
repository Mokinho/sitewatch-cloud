import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import { QueueClient } from '@azure/storage-queue'
import type { Dispatcher } from './dispatcher.js'
import { parseEvent } from './events.js'

export interface Consumer {
  name: string
  stop(): void
}

/**
 * Long-polls Amazon SQS (or LocalStack). A message is deleted only after it was dispatched,
 * so if the notifier crashes mid-way the queue delivers it again; the dispatcher drops the repeat.
 */
export function consumeSqs(dispatcher: Dispatcher, queueUrl: string, endpoint?: string, log = console.error): Consumer {
  const sqs = new SQSClient({ endpoint: endpoint || undefined, region: process.env.AWS_REGION || 'ap-southeast-1' })
  let running = true
  void (async () => {
    while (running) {
      try {
        const out = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }))
        for (const m of out.Messages ?? []) {
          try {
            await dispatcher.dispatch(parseEvent(m.Body ?? ''))
          } catch (err) {
            log(`[sqs] dropped bad message: ${(err as Error).message}`)
          }
          await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle }))
        }
      } catch (err) {
        log(`[sqs] ${(err as Error).message}; retrying in 5 s`)
        await sleep(5000)
      }
    }
  })()
  return { name: 'sqs', stop: () => { running = false } }
}

/** Polls Azure Queue Storage (or Azurite). The API writes base64-encoded JSON. */
export function consumeAzureQueue(dispatcher: Dispatcher, connectionString: string, queueName: string, log = console.error): Consumer {
  const queue = new QueueClient(connectionString, queueName)
  let running = true
  void (async () => {
    await queue.createIfNotExists().catch(() => undefined)
    while (running) {
      try {
        const out = await queue.receiveMessages({ numberOfMessages: 16, visibilityTimeout: 60 })
        for (const m of out.receivedMessageItems) {
          try {
            await dispatcher.dispatch(parseEvent(decodeAzure(m.messageText)))
          } catch (err) {
            log(`[azure] dropped bad message: ${(err as Error).message}`)
          }
          await queue.deleteMessage(m.messageId, m.popReceipt)
        }
        if (!out.receivedMessageItems.length) await sleep(5000)
      } catch (err) {
        log(`[azure] ${(err as Error).message}; retrying in 5 s`)
        await sleep(5000)
      }
    }
  })()
  return { name: 'azurequeue', stop: () => { running = false } }
}

export function decodeAzure(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return trimmed
  return Buffer.from(trimmed, 'base64').toString('utf8')
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
