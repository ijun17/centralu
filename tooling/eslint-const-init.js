export function variableOf(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)
    if (variable) return variable
  }
  return null
}

export function constInit(sourceCode, identifier, { anyKind = false } = {}) {
  const variable = variableOf(sourceCode, identifier)
  if (variable?.defs.length !== 1) return null
  const [def] = variable.defs
  if (def.type !== 'Variable' || (!anyKind && def.parent?.kind !== 'const') || !def.node.init) return null
  if (def.node.id.type === 'Identifier') return { init: def.node.init, pattern: null }
  if (def.node.id.type !== 'ObjectPattern') return null
  const pattern = def.node.id.properties.find((p) => p.type === 'Property' && !p.computed && p.value.type === 'Identifier' && p.value.name === identifier.name)
  return pattern ? { init: def.node.init, pattern } : null
}
