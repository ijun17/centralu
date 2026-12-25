export function standInPage(made: Element[] = []): Document {
  const element = (tag: string) => {
    const name = tag.toUpperCase()
    const el = {
      nodeType: 1, tagName: name, nodeName: name, namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: page, style: {},
      textContent: '', appendChild() {}, insertBefore() {}, removeChild() {}, setAttribute() {}, removeAttribute() {},
      addEventListener() {}, removeEventListener() {}, hasAttribute: () => true, contains: () => true, querySelector: () => null, focus() {},
    } as unknown as Element
    made.push(el)
    return el
  }
  const page = {
    addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} },
    createElement: element, createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text }), querySelector: () => null, activeElement: null,
  } as unknown as Document
  return page
}
