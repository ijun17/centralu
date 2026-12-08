import type { ICruiseOptions, IForbiddenRuleType } from 'dependency-cruiser'
import type { ModuleMap } from './modules.js'

declare const config: {
  forbidden: IForbiddenRuleType[]
  options: ICruiseOptions
  /** The module rules for a module map and the files it places */
  moduleRules(map: ModuleMap, files: string[]): IForbiddenRuleType[]
  /** sessions/remote's rule that it takes the links through their port only */
  remoteThroughLinkPort(map: ModuleMap, files: string[]): IForbiddenRuleType
  /** The file cycles refused: all but those through a module's port.ts with a type-only step */
  noCircular(map: ModuleMap): IForbiddenRuleType[]
}
export = config
