
const admin = require("firebase-admin");
const {indexMembers,matchMember}=require("./functions/truckyMatch");

const BASE = "https://e.truckyapp.com/api";
const COMPANY_ID = "21594";

// Trucky game ID for American Truck Simulator
const GAMES = {
  ATS: 2
};

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

async function truckyGet(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "United Roads Freight",
      "X-ACCESS-TOKEN": required("TRUCKY_API_TOKEN")
    }
  });

  const body = await response.text();

  if (!response.ok) {
    throw new Error(
      `Trucky API ${response.status} for ${path}: ${body.slice(0, 500)}`
    );
  }

  return JSON.parse(body);
}

function currentMonthDates() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 0));

  return {
    month: month + 1,
    year,
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10)
  };
}

async function getDistance(gameId, dates) {
  const params = new URLSearchParams({
    month: String(dates.month),
    year: String(dates.year),
    game: String(gameId),
    company_id: COMPANY_ID,
    perPage: "100",
    page: "1",
    stats_type: "real_miles"
  });

  const result = await truckyGet(
    `/v1/companies/leaderboards?${params}`
  );

  const rows = Array.isArray(result.data) ? result.data : [];

  const company = rows.find(
    row => Number(row.company_id) === Number(COMPANY_ID)
  );

  if (!company) {
    console.log(`No leaderboard entry found for game ${gameId}.`);
    return {
      distance: 0,
      unit: gameId === GAMES.ATS ? "mi" : "km"
    };
  }

  return {
    distance: Number(company.driven_distance || 0),
    unit: company.distance_unit || "km"
  };
}

async function getCompletedJobs(gameId, dates) {
  const params = new URLSearchParams({
    page: "1",
    status: "completed",
    game_id: String(gameId),
    dateFrom: dates.from,
    dateTo: dates.to
  });

  const result = await truckyGet(
    `/v1/company/${COMPANY_ID}/jobs?${params}`
  );

  return Number(result.total ?? result.data?.length ?? 0);
}


async function getAllCompanyMembers() {
  const members = [];
  let page = 1;
  let lastPage = 1;
  do {
    const params = new URLSearchParams({
      withSteam: "1",
      appends: "steam_profile",
      page: String(page),
      per_page: "100"
    });
    const result = await truckyGet(
      `/v1/company/${COMPANY_ID}/members?${params}`
    );
    if(!Array.isArray(result.data))throw new Error("Unexpected Trucky member response; verification was not updated.");
    const rows=result.data;
    members.push(...rows);
    lastPage=Number(result.last_page||1);
    if(!Number.isSafeInteger(lastPage)||lastPage<1||lastPage>20)throw new Error("Incomplete Trucky member pagination; verification was not updated.");
    page += 1;
  } while (page <= lastPage && page <= 20);
  return members;
}

async function getMemberStats(gameId, dates) {
  const params = new URLSearchParams({
    period: "monthly",
    month: String(dates.month),
    year: String(dates.year),
    game_id: String(gameId)
  });
  const result = await truckyGet(
    `/v2/company/${COMPANY_ID}/stats/members?${params}`
  );
  if(!Array.isArray(result.members))throw new Error("Unexpected Trucky member statistics response.");
  return result.members;
}

async function syncIndividualDriverStats(db, dates) {
  console.log("Retrieving Trucky member list and individual game statistics...");
  const [members, atsRows, driversSnap] = await Promise.all([
    getAllCompanyMembers(),
    getMemberStats(GAMES.ATS, dates),
    db.collection("drivers").get()
  ]);

  const memberBySteamId = indexMembers(members);
  // A malformed API response or a response containing only rounded numeric
  // Steam IDs must not invalidate the whole existing verified roster.
  if(!memberBySteamId.size)throw new Error("Trucky member response contained no usable exact SteamIDs; verification was not updated.");
  const atsByUserId = new Map(atsRows.map(row => [String(row.user_id), row]));
  const reasons={
    no_match:"Steam account has not yet been matched to a current Trucky company member.",
    ambiguous_member:"Multiple or conflicting Trucky member records matched.",
    member_id_missing:"Trucky member record did not include a usable member ID.",
    duplicate_driver:"More than one URF record uses this SteamID64."
  };
  const sameStamp=(a,b)=>a?.toMillis?.()===b?.toMillis?.();
  let linked=0,pending=0,skipped=0;
  const counts={};
  for(const driverDoc of driversSnap.docs){
    const original=driverDoc.data(),steamId=typeof original.truckySteamId==="string"?original.truckySteamId.trim():"";
    if(!/^\d{17}$/.test(steamId)||typeof original.authUid!=="string"||!original.authUid||original.authUid.includes("/"))continue;
    const result=await db.runTransaction(async tx=>{
      const ref=db.collection("driverTruckyStats").doc(original.authUid);
      const [fresh,priorSnap,duplicates,accounts]=await Promise.all([
        tx.get(driverDoc.ref),tx.get(ref),tx.get(db.collection("drivers").where("truckySteamId","==",steamId).limit(2)),
        tx.get(db.collection("drivers").where("authUid","==",original.authUid).limit(2))
      ]);
      if(!fresh.exists||fresh.data().authUid!==original.authUid||fresh.data().truckySteamId!==original.truckySteamId||
         !sameStamp(fresh.data().truckyLinkedAt,original.truckyLinkedAt)||accounts.docs.length!==1)return "skipped";
      const prior=priorSnap.data()||{};
      const legacy=prior.ets2&&!prior.legacyEts2Snapshot?{legacyEts2Snapshot:{stats:prior.ets2,ats:prior.ats??null,month:prior.month??null,year:prior.year??null,updatedAt:prior.updatedAt??null}}:{};
      const stamp=admin.firestore.FieldValue.serverTimestamp();
      const base={...legacy,verificationSteamId:steamId,verificationAttemptAt:stamp,updatedAt:stamp};
      const match=duplicates.docs.length>1?{reason:"duplicate_driver"}:matchMember(memberBySteamId,steamId);
      if(match.reason){
        tx.set(ref,{...base,linkStatus:"pending_verification",verificationReason:match.reason,message:reasons[match.reason],
          ...(prior.linkStatus==="verified"&&prior.updatedAt?{lastVerifiedAt:prior.lastVerifiedAt||prior.updatedAt}:{})},{merge:true});
        return match.reason;
      }
      const ats=atsByUserId.get(String(match.memberId))||{};
      tx.set(ref,{...base,linkStatus:"verified",verificationReason:"verified",message:"Trucky membership verified.",lastVerifiedAt:stamp,
        truckyUserId:Number(match.memberId),truckyName:match.member.name||original.name||original.displayName||"",
        period:"monthly",month:dates.month,year:dates.year,ats:{drivenDistance:Number(ats.driven_distance||0),distanceUnit:"mi",jobs:Number(ats.jobs||0),cargoMass:Number(ats.cargo_mass||0),revenue:Number(ats.revenue||0)}},{merge:true});
      return "verified";
    });
    if(result==="verified")linked++;
    else if(result==="skipped")skipped++;
    else{pending++;counts[result]=(counts[result]||0)+1;}
  }
  console.log("Trucky verification outcomes:",JSON.stringify({linked,pending,skipped,reasons:counts}));
  console.log(`Individual stats sync complete: ${linked} verified, ${pending} awaiting Trucky match.`);
}

async function main() {
  const serviceAccount = JSON.parse(
    required("FIREBASE_SERVICE_ACCOUNT")
  );

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }

  const db = admin.firestore();
  const dates = currentMonthDates();

  await syncIndividualDriverStats(db, dates);

  console.log("Retrieving United Roads Freight statistics...");
  console.log(`Month: ${dates.month}/${dates.year}`);

  const [company, allTime, ats, atsJobs] =
    await Promise.all([
      truckyGet(`/v1/company/${COMPANY_ID}`),
      truckyGet(`/v1/company/${COMPANY_ID}/stats`),
      getDistance(GAMES.ATS, dates),
      getCompletedJobs(GAMES.ATS, dates)
    ]);

  // Display ATS distance in miles.
  // Trucky may return either mi or km, so normalize defensively.
  const toMiles = (value, unit) => unit === "mi" ? value : unit === "km" ? value / 1.609344 : (() => { throw new Error(`Unsupported ATS distance unit: ${unit}`); })();

  const atsDistance = toMiles(ats.distance, ats.unit);

  const publicStats = {
    source: "Trucky VTC Hub",
    companyId: Number(COMPANY_ID),
    companyName: company.name || "United Roads Freight",
    game: "ATS",

    activeDrivers: Number(
      company.members_count ?? allTime.members ?? 0
    ),

    atsDistance,

    monthlyJobsATS: atsJobs,


    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  const publicRef = db.doc("publicCompanyStats/trucky");
  const previous = (await publicRef.get()).data();
  const legacy = previous?.ets2Distance != null && !previous.legacyCombinedSnapshot ? {legacyCombinedSnapshot:{atsDistance:previous.atsDistance??null,monthlyJobsATS:previous.monthlyJobsATS??null,ets2Distance:previous.ets2Distance,monthlyJobsETS2:previous.monthlyJobsETS2??null,totalDistance:previous.totalDistance??null,distanceUnit:previous.distanceUnit??null,deliveriesCompleted:previous.deliveriesCompleted??null,updatedAt:previous.updatedAt??null}} : {};
  await publicRef.set(
    {...publicStats,...legacy},
    { merge: true }
  );

  console.log("Successfully published Trucky statistics!");
  console.log(JSON.stringify({
    drivers: publicStats.activeDrivers,
    atsDistance,
    atsUnit: "mi",
    atsJobs,
  }));
}

main().catch(error => {
  console.error("SYNC ERROR:", error.message);
  console.error(error.stack);
  process.exitCode = 1;
});
