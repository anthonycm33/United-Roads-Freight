"use strict";
// The existing mods callable checks approved membership before invoking either helper.
// Never put the actual files in GitHub Pages or expose a permanent download-token URL.
const { getStorage } = require("firebase-admin/storage");
const { createHash } = require("node:crypto");
const BUCKET = "united-roads-freight.firebasestorage.app";
const PREFIX = "private-company-downloads/";
const FILES = [
  {
    "id": "fleet",
    "name": "URF Official Fleet Pack",
    "filename": "URF_Official_Fleet_Pack_V1.0(2).scs",
    "version": "1.0",
    "size": 6159154,
    "sha256": "66e3d01711bda4eca32b3f6aaaaaf18bc74a91583d1a0a846397dc350dedef52"
  },
  {
    "id": "recruitment",
    "name": "URF Recruitment Fleet 9001 / 91001",
    "filename": "URF_Recruitment_Fleet_9001_91001_V0.3(1).scs",
    "version": "0.3",
    "size": 698918,
    "sha256": "3e0837e3cc581a0eee6b75ef546b3e2e859fa4fc02a35730189428bab680f8f2"
  },
  {
    "id": "mats",
    "name": "URF Custom Floor Mats",
    "filename": "URF_Custom_Floor_Mats.scs",
    "version": "Not specified",
    "size": 207477,
    "sha256": "89127c3f7be9505ac2204d694d96608523f1f65b0cecd2f66a01e26a29c897de"
  },
  {
    "id": "truck-mudflaps",
    "name": "URF Custom Truck Mudflaps",
    "filename": "URF_Custom_Truck_Mudflaps.scs",
    "version": "Not specified",
    "size": 382298,
    "sha256": "601c1d5a596427c4e10c3f7517c755fa87578e6e011ab7b12ecf023b85c21208"
  },
  {
    "id": "trailer-mudflaps",
    "name": "URF Custom Trailer Mudflaps",
    "filename": "URF_Custom_Trailer_Mudflaps.scs",
    "version": "Not specified",
    "size": 388524,
    "sha256": "2564d6ed05058c801423cad06b8d1d1bb242daa890a45b30e3f68a1184115bcf"
  }
];
const objectFor = item => getStorage().bucket(BUCKET).file(PREFIX + item.filename);
async function checkFile(item) {
  try {
    const [metadata] = await objectFor(item).getMetadata();
    return Number(metadata.size) === item.size ? "Ready" : "Needs correct upload";
  } catch(error) {
    return Number(error.code) === 404 ? "Awaiting upload" : "Storage unavailable";
  }
}
async function companyFileList() {
  return Promise.all(FILES.map(async ({sha256,...item})=>({...item, status:await checkFile(item)})));
}
async function downloadCompanyFile(id, HttpsError) {
  const item = FILES.find(row=>row.id===id);
  if (!item) throw new HttpsError("not-found","Unknown company download.");
  try {
    const file = objectFor(item);
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size)!==item.size) throw new HttpsError("failed-precondition","The uploaded file does not match the approved version.");
    // Generation pins the exact object checked. The allowlist bounds download size to under 6 MiB.
    const object = getStorage().bucket(BUCKET).file(PREFIX + item.filename,{generation:metadata.generation});
    const [bytes] = await object.download();
    if (bytes.length!==item.size || createHash("sha256").update(bytes).digest("hex")!==item.sha256) throw new HttpsError("failed-precondition","The stored file does not match the approved checksum.");
    return { filename:item.filename, content:bytes.toString("base64") };
  } catch(error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("unavailable","The private company file is not available. Contact Operations.");
  }
}
module.exports = {companyFileList,downloadCompanyFile};
