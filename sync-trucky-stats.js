
const admin = require("firebase-admin");

const BASE = "https://e.truckyapp.com/api";
const COMPANY_ID = "21594";

// Trucky game IDs: 1 = ETS2, 2 = ATS
const GAMES = {
  ATS: 2,
  ETS2: 1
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

  console.log("Retrieving United Roads Freight statistics...");
  console.log(`Month: ${dates.month}/${dates.year}`);

  const [company, allTime, ats, ets2, atsJobs, ets2Jobs] =
    await Promise.all([
      truckyGet(`/v1/company/${COMPANY_ID}`),
      truckyGet(`/v1/company/${COMPANY_ID}/stats`),
      getDistance(GAMES.ATS, dates),
      getDistance(GAMES.ETS2, dates),
      getCompletedJobs(GAMES.ATS, dates),
      getCompletedJobs(GAMES.ETS2, dates)
    ]);

  // Preserve each game's native unit: ATS in miles, ETS2 in kilometres.
  // Trucky may return either mi or km, so normalize defensively.
  const toMiles = (value, unit) => unit === "mi" ? value : unit === "km" ? value / 1.609344 : (() => { throw new Error(`Unsupported ATS distance unit: ${unit}`); })();
  const toKilometres = (value, unit) => unit === "km" ? value : unit === "mi" ? value * 1.609344 : (() => { throw new Error(`Unsupported ETS2 distance unit: ${unit}`); })();

  const atsDistance = toMiles(ats.distance, ats.unit);
  const ets2Distance = toKilometres(ets2.distance, ets2.unit);
  const totalDistanceKm = atsDistance * 1.609344 + ets2Distance;

  const publicStats = {
    source: "Trucky VTC Hub",
    companyId: Number(COMPANY_ID),
    companyName: company.name || "United Roads Freight",
    game: "ATS and ETS2",

    activeDrivers: Number(
      company.members_count ?? allTime.members ?? 0
    ),

    atsDistance,
    ets2Distance,
    totalDistance: totalDistanceKm,
    distanceUnit: "km",

    monthlyJobsATS: atsJobs,
    monthlyJobsETS2: ets2Jobs,
    deliveriesCompleted: atsJobs + ets2Jobs,

    allTimeJobs: Number(allTime.jobs || 0),
    vehicles: Number(allTime.vehicles || 0),
    garages: Number(allTime.garages || 0),

    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await db.doc("publicCompanyStats/trucky").set(
    publicStats,
    { merge: true }
  );

  console.log("Successfully published Trucky statistics!");
  console.log(JSON.stringify({
    drivers: publicStats.activeDrivers,
    atsDistance,
    ets2Distance,
    atsUnit: "mi",
    ets2Unit: "km",
    totalUnit: "km",
    atsJobs,
    ets2Jobs,
    deliveriesCompleted: publicStats.deliveriesCompleted
  }));
}

main().catch(error => {
  console.error("SYNC ERROR:", error.message);
  console.error(error.stack);
  process.exitCode = 1;
});
