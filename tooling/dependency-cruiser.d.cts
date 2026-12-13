import type { ICruiseOptions, IForbiddenRuleType } from 'dependency-cruiser'
import type { ModuleMap } from './modules.js'

declare const config: {
  forbidden: IForbiddenRuleType[]
  options: ICruiseOptions
  moduleRules(map: ModuleMap, files: string[]): IForbiddenRuleType[]
  remoteThroughLinkPort(map: ModuleMap, files: string[]): IForbiddenRuleType
  noCircular(map: ModuleMap): IForbiddenRuleType[]
}
export = config
