const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

initializeApp();
const db = getFirestore();

function cleanString(value, field, max = 100) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new HttpsError("invalid-argument", field + " is required and must be " + max + " characters or fewer.");
  }
  return value.trim();
}


module.exports = { db, cleanString };
