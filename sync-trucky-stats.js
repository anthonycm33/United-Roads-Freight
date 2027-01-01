
const admin = require("firebase-admin");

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


function extractSteamId(member) {
  const candidates = [
    member?.steam_profile?.steam_id,
    member?.steam_profile?.external_user_id,
    member?.steam?.external_user_id,
    member?.steam?.steam_id,
    member?.external_user_id
  ];
  for (const value of candidates) {
    const id = value == null ? "" : String(value).trim();
    if (/^\d{17}$/.test(id)) return id;
  }
  return "";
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
    const rows = Array.isArray(result.data) ? result.data : [];
    members.push(...rows);
    lastPage = Number(result.last_page || 1);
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
  return Array.isArray(result.members) ? result.members : [];
}

async function syncIndividualDriverStats(db, dates) {
  console.log("Retrieving Trucky member list and individual game statistics...");
  const [members, atsRows, driversSnap] = await Promise.all([
    getAllCompanyMembers(),
    getMemberStats(GAMES.ATS, dates),
    db.collection("drivers").get()
  ]);

  const memberBySteamId = new Map();
  for (const member of members) {
    const steamId = extractSteamId(member);
    if (steamId) memberBySteamId.set(steamId, member);
  }
  const atsByUserId = new Map(atsRows.map(row => [String(row.user_id), row]));

  const batch = db.batch();
  let linked = 0;
  let pending = 0;

  for (const driverDoc of driversSnap.docs) {
    const driver = driverDoc.data();
    const steamId = String(driver.truckySteamId || "").trim();
    if (!/^\d{17}$/.test(steamId)) continue;

    const truckyMember = memberBySteamId.get(steamId);
    const statsRef = db.collection("driverTruckyStats").doc(driver.authUid || driverDoc.id);

    const prior = (await statsRef.get()).data();
    const legacy = prior?.ets2 && !prior.legacyEts2Snapshot ? {legacyEts2Snapshot:{stats:prior.ets2,ats:prior.ats??null,month:prior.month??null,year:prior.year??null,updatedAt:prior.updatedAt??null}} : {};

    if (!truckyMember) {
      pending += 1;
      batch.set(statsRef, {
        ...legacy,
        linkStatus: "pending_verification",
        message: "Steam account has not yet been matched to a current Trucky company member.",
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      continue;
    }

    const truckyUserId = truckyMember.id ?? truckyMember.user_id;
    if (truckyUserId == null) {
      pending += 1;
      batch.set(statsRef, {
        ...legacy,
        linkStatus: "pending_verification",
        message: "Trucky member record did not include a member ID.",
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      continue;
    }

    const ats = atsByUserId.get(String(truckyUserId)) || {};
    batch.set(statsRef, {
      ...legacy,
      linkStatus: "verified",
      truckyUserId: Number(truckyUserId),
      truckyName: truckyMember.name || driver.name || driver.displayName || "",
      period: "monthly",
      month: dates.month,
      year: dates.year,
      ats: {
        drivenDistance: Number(ats.driven_distance || 0),
        distanceUnit: "mi",
        jobs: Number(ats.jobs || 0),
        cargoMass: Number(ats.cargo_mass || 0),
        revenue: Number(ats.revenue || 0)
      },
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    linked += 1;
  }

  await batch.commit();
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
