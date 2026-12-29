"use strict";
const {activeMember}=require("./departmentReports");
const COLLECTIONS={promotion:"promotionRequests",leave:"leaveRequests"};
const ROLES=new Set(["admin","coo","hr","chro"]);
async function handleRequestDeletion(request,{db,FieldValue,HttpsError}){
  const fail=(code,message)=>{throw new HttpsError(code,message);};
  const uid=request.auth?.uid;
  if(!uid)fail("unauthenticated","Sign in to continue.");
  const input=request.data||{};
  if(!Object.hasOwn(COLLECTIONS,input.type)||typeof input.id!=="string"||
    !/^[a-zA-Z0-9_-]{1,150}$/.test(input.id)||typeof input.expectedStatus!=="string"||input.expectedStatus.length>80){
    fail("invalid-argument","Select a valid request.");
  }
  const collection=COLLECTIONS[input.type],ref=db.collection(collection).doc(input.id);
  // Preserve a private, recoverable copy; direct client access is denied by default.
  const archive=db.collection("requestDeletionArchive").doc();
  await db.runTransaction(async tx=>{
    const [lead,profiles]=await Promise.all([
      tx.get(db.collection("leadership").doc(uid)),
      tx.get(db.collection("drivers").where("authUid","==",uid).limit(2))
    ]);
    const role=lead.exists?lead.data().role:"";
    if(!ROLES.has(role)||profiles.docs.length!==1||!activeMember(profiles.docs[0].data(),uid)){
      fail("permission-denied","Only approved CEO, COO, CHRO or HR members may delete requests.");
    }
    const snap=await tx.get(ref);
    if(!snap.exists)fail("not-found","This request no longer exists. Refresh the list.");
    const record=snap.data();
    if((record.status||"Pending")!==input.expectedStatus)fail("failed-precondition","The request status changed. Refresh and review it before deleting.");
    tx.create(archive,{sourceCollection:collection,sourceId:input.id,record,deletedByUid:uid,deletedByRole:role,deletedAt:FieldValue.serverTimestamp()});
    tx.delete(ref);
  });
  return {success:true};
}
module.exports={handleRequestDeletion};
