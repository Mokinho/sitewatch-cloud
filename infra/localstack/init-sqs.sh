#!/bin/sh
# Runs inside LocalStack when it is ready: the same queues the CDK stack creates on real AWS.
awslocal sqs create-queue --queue-name sitewatch-events-dlq
DLQ_ARN=$(awslocal sqs get-queue-attributes --queue-url http://localhost:4566/000000000000/sitewatch-events-dlq --attribute-names QueueArn --query Attributes.QueueArn --output text)
awslocal sqs create-queue --queue-name sitewatch-events \
  --attributes "{\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"$DLQ_ARN\\\",\\\"maxReceiveCount\\\":\\\"5\\\"}\",\"VisibilityTimeout\":\"60\"}"
echo "SiteWatch queues ready"
