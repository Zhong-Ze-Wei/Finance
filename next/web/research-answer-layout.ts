const sectionNames = new Set(['结论','待核实','逐项对照']);

export function researchAnswerLayout(content: string): {conclusion:string; openQuestions?:string; details?:string} | null {
  const text = content.trim().replace(/\r\n/g,'\n');
  // A heading inside a quoted code example cannot be a section boundary.
  if (/^[ \t]*(?:```|~~~)/m.test(text)) return null;
  const headings = [...text.matchAll(/^ {0,3}(#{1,2})(?:[ \t]+([^\n]*))?$/gm)];
  if (headings[0]?.index!==0 || headings[0][2]?.trim()!=='结论') return null;
  const sections = new Map<string,string>();
  for (const [index,heading] of headings.entries()) {
    const name = heading[2]?.trim() ?? '';
    const body = text.slice(heading.index+heading[0].length,headings[index+1]?.index).trim();
    if (heading[1]!=='##' || !sectionNames.has(name) || sections.has(name) || !body) return null;
    sections.set(name,body);
  }
  return {
    conclusion: sections.get('结论')!,
    openQuestions: sections.get('待核实'),
    details: sections.get('逐项对照'),
  };
}
