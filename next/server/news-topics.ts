import { createHash, randomUUID } from 'node:crypto';
import type { StoreLike } from '../shared/contracts.ts';
import { topicTerms, type NewsTopic } from '../shared/news-topics.ts';
import { AppError } from './domain.ts';

export const newsTopicLimit=12;
export const newsTopics=(store:StoreLike)=>store.list<NewsTopic>('newsTopics',{limit:newsTopicLimit});

export function topicsForScope(store:StoreLike,id?:string) {
  if(!id||id==='all')return newsTopics(store);
  const topic=store.get<NewsTopic>('newsTopics',id);
  if(!topic)throw new AppError('该新闻主题已取消或不存在。',404,'TOPIC_NOT_FOUND');
  return [topic];
}

export function addNewsTopic(store:StoreLike,value:unknown,now:Date) {
  const name=typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' '):'';
  const terms=topicTerms(name);
  if(name.length>40||!terms.length||terms.length>8||/[\x00-\x1f\x7f]/.test(name))throw new AppError('请输入 1–40 个字符的主题，最多 8 个词。');
  const id='nt_'+createHash('sha256').update([...new Set(terms)].sort().join(' ')).digest('hex').slice(0,24);
  return store.transaction(()=>{
    if(store.get<NewsTopic>('newsTopics',id))throw new AppError('已关注这个主题。',409,'TOPIC_EXISTS');
    if(newsTopics(store).length>=newsTopicLimit)throw new AppError(`每个工作区可关注 ${newsTopicLimit} 个主题。`,409,'TOPIC_LIMIT');
    return store.put('newsTopics',{id,name,createdAt:now.toISOString(),version:randomUUID()});
  });
}

export function removeNewsTopic(store:StoreLike,id:string,version:unknown) {
  store.transaction(()=>{
    const [topic]=topicsForScope(store,id);
    if(!topic||topic.id!==id||topic.version!==version)throw new AppError('主题已更新，请重新读取。',409,'VERSION_CONFLICT');
    store.remove('newsTopics',id);
  });
}
