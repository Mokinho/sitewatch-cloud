import { CfnOutput, CfnParameter, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as ecs from 'aws-cdk-lib/aws-ecs'
import * as patterns from 'aws-cdk-lib/aws-ecs-patterns'
import * as secrets from 'aws-cdk-lib/aws-secretsmanager'
import * as sqs from 'aws-cdk-lib/aws-sqs'
import type { Construct } from 'constructs'

/**
 * SiteWatch Cloud on AWS:
 *   API (ECS Fargate behind a load balancer) → SQS queue (+ dead-letter queue and alarm) → notifier (Fargate, scales with queue depth)
 * Secrets live in Secrets Manager; each service's role can only do what it needs on the queue.
 * The same queue setup runs locally in LocalStack (infra/localstack/init-sqs.sh).
 */
export class SiteWatchStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props)

    const apiImage = new CfnParameter(this, 'ApiImage', { description: 'ECR image URI for the .NET API', default: 'public.ecr.aws/example/sitewatch-api:latest' })
    const notifierImage = new CfnParameter(this, 'NotifierImage', { description: 'ECR image URI for the Node notifier', default: 'public.ecr.aws/example/sitewatch-notifier:latest' })

    const dlq = new sqs.Queue(this, 'EventsDlq', {
      queueName: 'sitewatch-events-dlq',
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    })
    const queue = new sqs.Queue(this, 'Events', {
      queueName: 'sitewatch-events',
      visibilityTimeout: Duration.seconds(60),
      retentionPeriod: Duration.days(4),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    })
    queue.applyRemovalPolicy(RemovalPolicy.DESTROY)

    // Anything in the dead-letter queue means alerts were not delivered: page someone.
    new cloudwatch.Alarm(this, 'UndeliveredAlerts', {
      alarmName: 'sitewatch-undelivered-alerts',
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    })

    const jwtKey = new secrets.Secret(this, 'JwtKey', { generateSecretString: { passwordLength: 64, excludePunctuation: true } })
    const checkerKey = new secrets.Secret(this, 'CheckerKey', { generateSecretString: { passwordLength: 48, excludePunctuation: true } })
    const database = new secrets.Secret(this, 'DatabaseUrl', { description: 'PostgreSQL connection string (set after deploy)' })

    // No NAT gateway (the biggest idle cost): tasks run in public subnets behind security groups.
    const vpc = new ec2.Vpc(this, 'Vpc', { maxAzs: 2, natGateways: 0, subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC }] })
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, containerInsightsV2: ecs.ContainerInsights.ENABLED })

    const api = new patterns.ApplicationLoadBalancedFargateService(this, 'Api', {
      cluster,
      serviceName: 'sitewatch-api',
      cpu: 256,
      memoryLimitMiB: 512,
      desiredCount: 1,
      assignPublicIp: true,
      taskSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      minHealthyPercent: 100,
      circuitBreaker: { rollback: true },
      taskImageOptions: {
        image: ecs.ContainerImage.fromRegistry(apiImage.valueAsString),
        containerPort: 8080,
        environment: {
          ASPNETCORE_ENVIRONMENT: 'Production',
          Events__Provider: 'sqs',
          Events__QueueUrl: queue.queueUrl,
          Cors__Origins: 'https://mokinho.github.io',
        },
        secrets: {
          Jwt__Key: ecs.Secret.fromSecretsManager(jwtKey),
          Checker__Key: ecs.Secret.fromSecretsManager(checkerKey),
          DATABASE_URL: ecs.Secret.fromSecretsManager(database),
        },
      },
    })
    api.targetGroup.configureHealthCheck({ path: '/health' })
    queue.grantSendMessages(api.taskDefinition.taskRole)

    // The notifier only consumes the queue here; the pattern scales tasks with queue depth.
    const notifier = new patterns.QueueProcessingFargateService(this, 'Notifier', {
      cluster,
      serviceName: 'sitewatch-notifier',
      queue,
      cpu: 256,
      memoryLimitMiB: 512,
      minScalingCapacity: 1,
      minHealthyPercent: 100,
      circuitBreaker: { rollback: true },
      maxScalingCapacity: 2,
      assignPublicIp: true,
      taskSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      image: ecs.ContainerImage.fromRegistry(notifierImage.valueAsString),
      environment: { AWS_REGION: this.region, CORS_ORIGINS: 'https://mokinho.github.io' },
    })

    new CfnOutput(this, 'ApiUrl', { value: `http://${api.loadBalancer.loadBalancerDnsName}` })
    new CfnOutput(this, 'NotifierService', { value: notifier.service.serviceName })
    new CfnOutput(this, 'QueueUrl', { value: queue.queueUrl })
  }
}
