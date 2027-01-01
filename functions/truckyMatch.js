"use strict";
// SteamIDs exceed Number.MAX_SAFE_INTEGER. Never round or coerce a JSON
// numeric ID into a match: require exact text received from Trucky.
function steamCandidates(member){
 const values=[member?.steam_profile?.steam_id,member?.steam_profile?.external_user_id,member?.steam?.external_user_id,member?.steam?.steam_id,member?.external_user_id];
 return [...new Set(values.filter(v=>typeof v==="string"&&/^\d{17}$/.test(v.trim())).map(v=>v.trim()))];
}
function indexMembers(members){
 const map=new Map();
 for(const m of members){
   const ids=steamCandidates(m);
   for(const id of ids){
     const old=map.get(id);
     map.set(id,old||ids.length!==1?{reason:"ambiguous_member"}:{member:m});
   }
 }
 return map;
}
function matchMember(index,id){
 const match=index.get(id);
 if(!match)return {reason:"no_match"};
 if(match.reason)return match;
 const raw=match.member.id??match.member.user_id;
 const memberId=typeof raw==="number"&&Number.isSafeInteger(raw)&&raw>0?String(raw):typeof raw==="string"&&/^\d+$/.test(raw)&&Number.isSafeInteger(Number(raw))&&Number(raw)>0?raw:"";
 return memberId?{member:match.member,memberId}:{reason:"member_id_missing"};
}
module.exports={steamCandidates,indexMembers,matchMember};
