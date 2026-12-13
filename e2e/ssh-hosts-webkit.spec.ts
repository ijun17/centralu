import { test } from '@playwright/test'
import { sshHostsTests } from './fixtures/ssh-hosts.js'

test.use({ browserName: 'webkit' })

sshHostsTests()
