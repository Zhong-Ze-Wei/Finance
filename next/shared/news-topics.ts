export interface NewsTopic { id:string; name:string; createdAt:string; version:string }

export function topicTerms(value:string) {
  return value.normalize('NFKC').toLowerCase().replace(/([a-z0-9]+)/g,' $1 ').match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function newsTopicMatcher(name:string) {
  const terms=topicTerms(name);
  return ({title,content}:{title:string;content:string})=>{
    const words=topicTerms(`${title} ${content}`);
    const alphabetic=new Set(words.filter(word=>/^[a-z0-9]+$/.test(word)));
    return terms.length>0 && terms.every(term=>/^[a-z0-9]+$/.test(term)?alphabetic.has(term):words.some(word=>word.includes(term)));
  };
}
