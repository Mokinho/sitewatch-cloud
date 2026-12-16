import { App } from 'aws-cdk-lib'
import { SiteWatchStack } from '../lib/sitewatch-stack.js'

const app = new App()
new SiteWatchStack(app, 'SiteWatchCloud', { env: { region: process.env.CDK_DEFAULT_REGION || 'ap-southeast-1' } })
