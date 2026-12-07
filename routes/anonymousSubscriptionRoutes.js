const express = require("express");
const { 
  createAnonymousSubscription,
  createAnonymousSubscriptionAfterAuth,
  handleAnonymousSubscriptionWebhook,
  getAnonymousSubscriptions
} = require("../controllers/anonymousSubscriptionController");

const router = express.Router();

// Create anonymous subscription (no auth required)
router.post("/anonymous-subscription/create", createAnonymousSubscription);

// Create actual subscription after card authorization
router.post("/anonymous-subscription/create-after-auth", createAnonymousSubscriptionAfterAuth);

// CloudPayments webhook for anonymous subscriptions (no auth required)
router.post("/anonymous-subscription/webhook", handleAnonymousSubscriptionWebhook);

// Get anonymous subscriptions (for admin panel - should add auth later)
router.get("/anonymous-subscription/list", getAnonymousSubscriptions);

module.exports = router;
