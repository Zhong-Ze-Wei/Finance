import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { channelDeliveryIssues } from './event-history.ts';
import { channelChoices } from '../web/channel-selection.ts';

test('channel issue counts include old failures outside the recent window and resolve after retry',()=>{
 const store=new Store();try{
 store.put('deliveries',{id:'old',channelId:'mail',status:'failed'});
 store.put('deliveries',{id:'unknown',channelId:'mail',status:'unknown'});
 store.put('deliveries',{id:'other',channelId:'other',status:'failed'});
 for(let i=0;i<250;i++)store.put('deliveries',{id:`new-${i}`,channelId:'mail',status:'accepted'});
 assert.equal(channelDeliveryIssues(store).get('mail'),2);
 const choices=channelChoices([{id:'mail',name:'Email',kind:'email',enabled:true,config:{},version:1,deliveryIssues:2}],['mail']);
 assert.equal(choices[0].deliveryIssues,2);assert.equal(choices[0].enabled,true);
 store.put('deliveries',{id:'old',channelId:'mail',status:'accepted'});
 assert.equal(channelDeliveryIssues(store).get('mail'),1);
 store.put('deliveries',{id:'unknown',channelId:'mail',status:'accepted'});
 assert.equal(channelDeliveryIssues(store).has('mail'),false);
 assert.equal(channelDeliveryIssues(store).get('other'),1);
 }finally{store.close();}
});
