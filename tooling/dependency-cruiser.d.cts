import type { ICruiseOptions, IForbiddenRuleType } from 'dependency-cruiser'
import type { ModuleMap } from './modules.js'

declare const config: {
  forbidden: IForbiddenRuleType[]
  options: ICruiseOptions
  /** The module rules for a module map and the files it places */
  moduleRules(map: ModuleMap, files: string[]): IForbiddenRuleType[]
  /** sessions/remote's rule that it takes the links through their port only */
  remoteThroughLinkPort(map: ModuleMap, files: string[]): IForbiddenRuleType
}
export = config
