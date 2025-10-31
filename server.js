require("dotenv").config();
const express = require("express");
const axios = require("axios");
const cors = require("cors");
const bodyParser = require("body-parser");
const nodemailer = require("nodemailer");
const { router: authRoutes } = require("./routes/auth.js");

// ==========================
// APP SETUP
// ==========================
const app = express();
app.use(cors());
app.use(bodyParser.json());

// ==========================
// UTILITIES
// ==========================
const now = () => Math.floor(Date.now() / 1000);

// Centralized error handler
const handleError = (res, message, error, status = 500) => {
  console.error(`${message}:`, error.message || error);
  res.status(status).json({ success: false, message, error: error.message });
};

// ==========================
// EMAIL SERVICE
// ==========================
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

const sendEmail = async ({ to, subject, body }) =>
  transporter.sendMail({
    from: `"Stalwart RealEstate" <${process.env.EMAIL_USER}>`,
    to,
    subject,
    html: body,
  });

app.post("/api/send-email", async (req, res) => {
  try {
    const formData = req.body;

    const emailBody = `
      <h2>Enquiry For ${formData?.enquiry_for}</h2>
      <ul>
        ${Object.entries(formData)
          .map(
            ([key, value]) =>
              `<li><b style="text-transform: capitalize;">${key}:</b> ${
                value || "N/A"
              }</li>`
          )
          .join("")}
      </ul>
    `;

    const result = await sendEmail({
      to: process.env.RECEIVER_EMAIL,
      subject: `Enquiry For ${
        formData?.enquiry_for ? formData?.enquiry_for : "New Form "
      }`,
      body: emailBody,
    });

    res.status(200).json({ success: true, result });
  } catch (error) {
    handleError(res, "Error sending email", error);
  }
});

// ==========================
// EAGLE API TOKEN HANDLER
// ==========================
let eagleToken = { value: null, expiry: null };

const getEagleToken = async () => {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.EAGLE_CLIENT_ID}:${process.env.EAGLE_CLIENT_SECRET}`,
  };

  const { data } = await axios.post(
    "https://www.eagleagent.com.au/api/v3/token",
    {},
    { headers }
  );

  eagleToken.value = data.data.token.token;
  eagleToken.expiry = data.data.token.expiresAt;
  console.log("✅ Eagle token refreshed.");
};

const withEagleToken = async (req, res, next) => {
  if (!eagleToken.value || now() >= eagleToken.expiry) {
    console.log("Eagle token missing/expired — refreshing...");
    await getEagleToken();
  }
  next();
};

// ==========================
// DOMAIN API TOKEN HANDLER
// ==========================
let domainToken = { value: null, expiry: null };

const getDomainToken = async () => {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: process.env.DOMAIN_CLIENT_ID,
    client_secret: process.env.DOMAIN_CLIENT_SECRET,
    scope: "api_listings_read api_agencies_read",
  });

  const { data } = await axios.post(
    "https://auth.domain.com.au/v1/connect/token",
    body,
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  domainToken.value = data.access_token;
  domainToken.expiry = Date.now() + data.expires_in * 900; // 90% lifetime
  console.log("✅ Domain token refreshed.");
};

const withDomainToken = async (req, res, next) => {
  if (!domainToken.value || Date.now() >= domainToken.expiry) {
    console.log("Domain token missing/expired — refreshing...");
    await getDomainToken();
  }
  next();
};

// ==========================
// GRAPHQL PROXIES
// ==========================
const graphqlProxy = async (res, url, token, body) => {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const { data } = await axios.post(url, body, { headers });
  return data;
};

// Eagle GraphQL Proxy
app.post("/api/graphql", withEagleToken, async (req, res) => {
  try {
    const data = await graphqlProxy(
      res,
      `${process.env.EAGLE_API_BASE_URL}/api/v3/graphql`,
      eagleToken.value,
      req.body
    );
    res.json(data);
  } catch (error) {
    handleError(res, "Eagle GraphQL request failed", error);
  }
});

// Domain GraphQL Proxy
app.post("/api/domain-graphql", withDomainToken, async (req, res) => {
  try {
    const data = await graphqlProxy(
      res,
      "https://api.domain.com.au/v1/graphql",
      domainToken.value,
      req.body
    );
    res.json(data);
  } catch (error) {
    handleError(res, "Domain GraphQL request failed", error);
  }
});

// ==========================
// ROOT + DEBUG
// ==========================
app.get("/", (_, res) => res.send("Hello from Stalwart RealEstate!"));

app.get("/api/token", async (req, res) => {
  if (!eagleToken.value || now() >= eagleToken.expiry) await getEagleToken();
  res.json({
    token: eagleToken.value,
    expiresAt: eagleToken.expiry,
    currentTime: now(),
    expiresIn: eagleToken.expiry ? eagleToken.expiry - now() : null,
  });
});

// ==========================
// ROUTES
// ==========================
app.use("/api/auth", authRoutes);

// ==========================
// SERVER START
// ==========================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`🚀 Server running on http://localhost:${PORT}`)
);
