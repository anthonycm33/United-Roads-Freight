const admin = require("firebase-admin");

const BASE = "https://e.truckyapp.com/api";
const COMPANY_ID = "21594";
const GAME_ATS = 2;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function truckyGet(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/json",
      "User-Agent": "United Roads Freight",
      "X-ACCESS-TOKEN": required("TRUCKY_API_TOKEN")
    }
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Trucky API ${response.status} for ${path}: ${body.slice(0, 500)}`);
  }
  try { return JSON.parse(body); }
  catch { throw new Error(`Trucky returned non-JSON data for ${path}`); }
}

async function main() {
  const serviceAccount = JSON.parse(required("FIREBASE_SERVICE_ACCOUNT"));
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  }
  const db = admin.firestore();

  // Trucky's OpenAPI specification defines company detail, all-time stats,
  // and monthly stats at these endpoints. Company ID 21594 is URF.
  const [company, allTime, monthly] = await Promise.all([
    truckyGet(`/v1/company/${COMPANY_ID}`),
    truckyGet(`/v1/company/${COMPANY_ID}/stats`),
    truckyGet(`/v1/company/${COMPANY_ID}/stats/monthly`)
  ]);

  const ats = monthly.ats || {};
  const ets2 = monthly.ets2 || {};
  const unit = company.preferred_distance_unit || "km";
  const atsDistance = Number(ats.real || 0);
  const ets2Distance = Number(ets2.real || 0);

  const publicStats = {
    source: "Trucky VTC Hub",
    companyId: Number(COMPANY_ID),
    companyName: company.name || "United Roads Freight",
    game: "ATS and ETS2",
    activeDrivers: Number(company.members_count ?? allTime.members ?? 0),
    atsDistance: atsDistance,
    ets2Distance: ets2Distance,
    totalDistance: atsDistance + ets2Distance,
    distanceUnit: unit,
    deliveriesCompleted: Number(monthly.total?.jobs_completed ??
      (Number(ats.jobs_completed || 0) + Number(ets2.jobs_completed || 0))),
    monthlyJobsATS: Number(ats.jobs_completed || 0),
    monthlyJobsETS2: Number(ets2.jobs_completed || 0),
    allTimeJobs: Number(allTime.jobs || 0),
    vehicles: Number(allTime.vehicles || 0),
    garages: Number(allTime.garages || 0),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await db.doc("publicCompanyStats/trucky").set(publicStats, { merge: true });
  console.log("Published Trucky company statistics to Firestore.");
  console.log(JSON.stringify({ drivers: publicStats.activeDrivers, unit, atsDistance, ets2Distance, deliveriesCompleted: publicStats.deliveriesCompleted }));
}

main().catch(error => {
  console.error("ERROR MESSAGE:", error.message);
  console.error("ERROR CODE:", error.code);
  console.error("ERROR DETAILS:", error.details || "None");
  console.error("ERROR STACK:", error.stack);
  process.exitCode = 1;
});
