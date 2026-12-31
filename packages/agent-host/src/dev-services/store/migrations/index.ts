import type { MigrationHost, MigrationStep } from './context.js'
import { StepV27 } from './v27.js'
import { StepsV28ToV40 } from './v28-v40.js'
import { StepsV41ToV47 } from './v41-v47.js'
import { StepsV48ToV54 } from './v48-v54.js'
import { StepsV55 } from './v55.js'
import { StepsV58 } from './v58.js'
import { StepsV62 } from './v62.js'
import { StepsV65 } from './v65.js'
import { StepsV75 } from './v75.js'
import { StepsV80 } from './v80.js'
import { StepsV86 } from './v86.js'
import { StepsV87 } from './v87.js'
import { StepsV88 } from './v88.js'
import { StepsV89 } from './v89.js'
import { StepsV90 } from './v90.js'
import { StepsV91 } from './v91.js'
import { StepsV93 } from './v93.js'
import { StepsV94 } from './v94.js'
import { StepsV95 } from './v95.js'

export function migrationSteps(host: MigrationHost): MigrationStep[] {
  return [
    ...new StepV27(host).steps(),
    ...new StepsV28ToV40(host).steps(),
    ...new StepsV41ToV47(host).steps(),
    ...new StepsV48ToV54(host).steps(),
    ...new StepsV55(host).steps(),
    ...new StepsV58(host).steps(),
    ...new StepsV62(host).steps(),
    ...new StepsV65(host).steps(),
    ...new StepsV75(host).steps(),
    ...new StepsV80(host).steps(),
    ...new StepsV86(host).steps(),
    ...new StepsV87(host).steps(),
    ...new StepsV88(host).steps(),
    ...new StepsV89(host).steps(),
    ...new StepsV90(host).steps(),
    ...new StepsV91(host).steps(),
    ...new StepsV93(host).steps(),
    ...new StepsV94(host).steps(),
    ...new StepsV95(host).steps(),
  ]
}
