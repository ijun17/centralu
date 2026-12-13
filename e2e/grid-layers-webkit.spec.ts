import { test } from '@playwright/test'
import { gridLayerTests } from './fixtures/grid-layers.js'

test.use({ browserName: 'webkit' })

gridLayerTests()
