import assert from 'node:assert/strict'
import { test } from 'node:test'
import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { SiteWatchStack } from '../lib/sitewatch-stack.js'

const template = Template.fromStack(new SiteWatchStack(new App(), 'Test', { env: { region: 'ap-southeast-1' } }))

test('events queue has a dead-letter queue, encryption and an alarm', () => {
  template.resourceCountIs('AWS::SQS::Queue', 2)
  template.hasResourceProperties('AWS::SQS::Queue', {
    QueueName: 'sitewatch-events',
    SqsManagedSseEnabled: true,
    RedrivePolicy: { maxReceiveCount: 5, deadLetterTargetArn: Match.anyValue() },
  })
  template.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmName: 'sitewatch-undelivered-alerts', Threshold: 0 })
})

test('API and notifier run on ECS Fargate, API behind a load balancer with health checks', () => {
  template.resourceCountIs('AWS::ECS::Service', 2)
  template.hasResourceProperties('AWS::ECS::Service', { ServiceName: 'sitewatch-api', LaunchType: 'FARGATE' })
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', { HealthCheckPath: '/health' })
  template.resourceCountIs('AWS::EC2::NatGateway', 0)
})

test('secrets are generated, never hard-coded', () => {
  template.resourceCountIs('AWS::SecretsManager::Secret', 3)
  const json = JSON.stringify(template.toJSON())
  assert.ok(!/Jwt__Key"\s*,\s*"Value":"[A-Za-z0-9]{20,}/.test(json))
})

test('least privilege: the API can only send, the notifier can only consume', () => {
  const policies = Object.values(template.findResources('AWS::IAM::Policy')) as { Properties: { PolicyDocument: { Statement: { Action: string | string[] }[] } } }[]
  const actions = policies.map((p) => p.Properties.PolicyDocument.Statement.flatMap((s) => s.Action))
  assert.ok(actions.some((a) => a.includes('sqs:SendMessage') && !a.includes('sqs:ReceiveMessage')))
  assert.ok(actions.some((a) => a.includes('sqs:ReceiveMessage') && a.includes('sqs:DeleteMessage') && !a.includes('sqs:SendMessage')))
  // The API task role never gets receive rights.
  assert.ok(!actions.some((a) => a.includes('sqs:SendMessage') && a.includes('sqs:ReceiveMessage')))
})
