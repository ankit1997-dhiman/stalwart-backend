const express = require("express");
const axios = require("axios");
const dotenv = require("dotenv");
const cors = require("cors");
const bodyParser = require("body-parser");
const nodemailer = require("nodemailer"); // <-- added

const { router: authRoutes } = require("./routes/auth.js");

dotenv.config();

const app = express();

app.use(cors());
app.use(bodyParser.json());

let sessionToken = null;
let tokenExpiry = null;

const sendEmail = async ({ to, subject, body }) => {
  try {
    // Setup transporter (use your own SMTP provider or Gmail)
    let transporter = nodemailer.createTransport({
      service: "gmail", // or "hotmail", "yahoo", etc.
      auth: {
        user: process.env.EMAIL_USER, // your email
        pass: process.env.EMAIL_PASS, // app password (not normal password)
      },
    });

    // Send email
    let info = await transporter.sendMail({
      from: `"Stalwart RealEstate" <${process.env.EMAIL_USER}>`,
      to,
      subject,
      html: body, // HTML content
    });

    return info;
  } catch (error) {
    console.error("Error sending email:", error.message);
    throw error;
  }
};

// ---------------------------
// 🔹 EMAIL SEND ENDPOINT
// ---------------------------
app.post("/api/send-email", async (req, res) => {
  try {
    const formData = req.body; // all fields (dynamic)

    // Build email body dynamically
    let emailBody = "<h2>New Form Submission</h2><ul>";
    for (const [key, value] of Object.entries(formData)) {
      emailBody += `<li><b style="text-transform: capitalize;">${key}:</b> ${
        value || "N/A"
      }</li>`;
    }
    emailBody += "</ul>";

    const result = await sendEmail({
      to: process.env.RECEIVER_EMAIL,
      subject: `New Form Submission from ${formData.fullName || "Unknown"}`,
      body: emailBody,
    });

    res.status(200).json({ success: true, result });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ---------------------------
// Eagle API Token Management
// ---------------------------
const getSessionToken = async () => {
  try {
    const response = await axios.post(
      `https://www.eagleagent.com.au/api/v3/token`,
      {},
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.EAGLE_CLIENT_ID}:${process.env.EAGLE_CLIENT_SECRET}`,
        },
      }
    );

    sessionToken = response.data.data.token.token;
    tokenExpiry = response.data.data.token.expiresAt;
    console.log("Session token acquired.");
  } catch (error) {
    console.error("Error fetching session token:", error.message);
  }
};

const tokenMiddleware = async (req, res, next) => {
  const currentTime = Math.floor(Date.now() / 1000);

  if (!sessionToken || (tokenExpiry && currentTime >= tokenExpiry)) {
    console.log("Token expired or missing, fetching a new one...");
    await getSessionToken();
  }

  next();
};

// GraphQL proxy route
app.post("/api/graphql", tokenMiddleware, async (req, res) => {
  try {
    const response = await axios.post(
      `${process.env.EAGLE_API_BASE_URL}/api/v3/graphql`,
      req.body,
      {
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
        },
      }
    );
    res.status(200).json(response.data);
  } catch (error) {
    console.log(error);
    console.error("Error in GraphQL request:", error.message);
    res.status(500).json({
      error: "GraphQL request failed",
      details: error.message,
    });
  }
});

// Root
app.get("/", (req, res) => {
  res.send(`Hello from Stalwart RealEstate!`);
});

// Debug token route
app.get("/api/token", async (req, res) => {
  if (!sessionToken || Math.floor(Date.now() / 1000) >= tokenExpiry) {
    await getSessionToken();
  }
  res.json({
    token: sessionToken,
    expiresAt: tokenExpiry,
    currentTime: Math.floor(Date.now() / 1000),
    expiresIn: tokenExpiry ? tokenExpiry - Math.floor(Date.now() / 1000) : null,
  });
});

// Routes
app.use("/api/auth", authRoutes);

// ---------------------------
// 🔹 PROPERTIES FILTER ENDPOINT
// ---------------------------
app.post("/api/properties", tokenMiddleware, async (req, res) => {
  try {
    const { status = "Active", limit = 10 } = req.body;

    // Minimal working GraphQL query with only valid fields
    const query = `
      query GetProperties($first: Int, $status: [PropertyStatusEnum!]) {
        properties(first: $first, status: $status) {
          totalCount
          nodes {
            id
            headline
            description
            status
            address {
              formattedAddress
            }
          }
        }
      }
    `;

    const variables = {
      first: limit,
      status: [status],
    };

    // Call Eagle API
    const response = await axios.post(
      `${process.env.EAGLE_API_BASE_URL}/api/v3/graphql`,
      { query, variables },
      {
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
        },
      }
    );

    console.log("Eagle API Response:", JSON.stringify(response.data, null, 2));

    const properties = response.data?.data?.properties;

    if (!properties) {
      return res.status(500).json({
        success: false,
        error: "No properties found in Eagle API response",
        rawResponse: response.data,
      });
    }

    res.status(200).json(properties);
  } catch (error) {
    console.error("Error fetching properties:", error.message);
    if (error.response) {
      console.error(
        "Eagle API error response:",
        JSON.stringify(error.response.data, null, 2)
      );
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
