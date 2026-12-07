const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const TRIAL_DAYS = 5;
const SUBSCRIPTION_PRICE = 149; // 149₽ per month

// Create anonymous subscription payment
async function createAnonymousSubscription(req, res) {
  try {
    const { name, phone, email } = req.body;

    // Validation
    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and phone are required' });
    }

    // Validate phone format (basic check)
    const phoneRegex = /^[\d\s\-\+\(\)]+$/;
    if (!phoneRegex.test(phone)) {
      return res.status(400).json({ error: 'Invalid phone format' });
    }

    // Check if CloudPayments credentials are configured
    const publicId = process.env.CLOUDPAYMENTS_PUBLIC_ID;
    const apiSecret = process.env.CLOUDPAYMENTS_API_SECRET;

    if (!publicId || !apiSecret) {
      return res.status(500).json({ 
        error: 'CloudPayments credentials not configured',
        details: 'Please set CLOUDPAYMENTS_PUBLIC_ID and CLOUDPAYMENTS_API_SECRET in environment'
      });
    }

    // Create anonymous subscription record
    const subscription = await prisma.anonymousSubscription.create({
      data: {
        name: name.trim(),
        phone: phone.trim(),
        email: email ? email.trim() : null,
        plan: 'hosting_support',
        amount: SUBSCRIPTION_PRICE * 100, // in kopecks
        currency: 'RUB',
        status: 'pending',
        trialEndsAt: new Date(Date.now() + (TRIAL_DAYS * 24 * 60 * 60 * 1000)),
        nextPaymentDate: new Date(Date.now() + (TRIAL_DAYS * 24 * 60 * 60 * 1000))
      }
    });

    // Prepare CloudPayments data for widget
    const invoiceId = `anon_${subscription.id}_${Date.now()}`;
    const description = 'Хостинг + сопровождение — подписка';

    const cloudPaymentsDataForWidget = {
      PublicId: publicId,
      Description: description,
      Amount: 1, // 1₽ for card binding (auth)
      Currency: 'RUB',
      InvoiceId: invoiceId,
      AccountId: subscription.id, // Use subscription ID as account ID
      Email: email || undefined,
      Phone: phone,
      Name: name,
      RequireConfirmation: true,
      TrialPeriod: TRIAL_DAYS,
      Recurrent: {
        Interval: 'Month',
        Period: 1,
        amount: SUBSCRIPTION_PRICE * 100, // 14900 kopecks = 149₽
        startDate: new Date(Date.now() + (TRIAL_DAYS * 24 * 60 * 60 * 1000)).toISOString().split('T')[0]
      }
    };

    console.log('[ANONYMOUS SUBSCRIPTION] Created:', {
      subscriptionId: subscription.id,
      name: name,
      phone: phone,
      invoiceId: invoiceId
    });

    return res.json({
      success: true,
      cloudPayments: cloudPaymentsDataForWidget,
      subscriptionId: subscription.id,
      trialDays: TRIAL_DAYS,
      price: SUBSCRIPTION_PRICE
    });

  } catch (error) {
    console.error('[ANONYMOUS SUBSCRIPTION ERROR]', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

// Handle CloudPayments webhook for anonymous subscriptions
async function handleAnonymousSubscriptionWebhook(req, res) {
  try {
    const eventData = req.body;
    const eventType = eventData.OperationType || eventData.Event;

    console.log('[ANONYMOUS SUBSCRIPTION WEBHOOK]', {
      eventType: eventType,
      accountId: eventData.AccountId,
      transactionId: eventData.TransactionId,
      amount: eventData.Amount
    });

    // Find subscription by accountId (which is subscription.id)
    const subscription = await prisma.anonymousSubscription.findUnique({
      where: { id: eventData.AccountId }
    });

    if (!subscription) {
      console.error('[ANONYMOUS SUBSCRIPTION] Subscription not found:', eventData.AccountId);
      return res.status(404).json({ error: 'Subscription not found' });
    }

    switch (eventType) {
      case 'Pay':
      case 'Payment':
        // Payment successful - update subscription status
        await prisma.anonymousSubscription.update({
          where: { id: subscription.id },
          data: {
            status: 'active',
            cloudPaymentsTransactionId: eventData.TransactionId,
            lastPaymentAt: new Date(),
            cloudPaymentsSubscriptionId: eventData.SubscriptionId || null
          }
        });
        console.log('[ANONYMOUS SUBSCRIPTION] Payment successful:', subscription.id);
        break;

      case 'Recurrent':
        // Recurrent payment successful
        await prisma.anonymousSubscription.update({
          where: { id: subscription.id },
          data: {
            status: 'active',
            lastPaymentAt: new Date(),
            nextPaymentDate: new Date(Date.now() + (30 * 24 * 60 * 60 * 1000)) // Next month
          }
        });
        console.log('[ANONYMOUS SUBSCRIPTION] Recurrent payment successful:', subscription.id);
        break;

      case 'Cancel':
      case 'SubscriptionCancelled':
        // Subscription cancelled
        await prisma.anonymousSubscription.update({
          where: { id: subscription.id },
          data: {
            status: 'cancelled'
          }
        });
        console.log('[ANONYMOUS SUBSCRIPTION] Subscription cancelled:', subscription.id);
        break;

      case 'Fail':
      case 'PaymentFailed':
        // Payment failed
        console.error('[ANONYMOUS SUBSCRIPTION] Payment failed:', subscription.id, eventData);
        break;

      default:
        console.log('[ANONYMOUS SUBSCRIPTION] Unknown event type:', eventType);
    }

    return res.json({ success: true });

  } catch (error) {
    console.error('[ANONYMOUS SUBSCRIPTION WEBHOOK ERROR]', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

// Get anonymous subscriptions (for admin panel)
async function getAnonymousSubscriptions(req, res) {
  try {
    const subscriptions = await prisma.anonymousSubscription.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100 // Limit to last 100
    });

    return res.json({
      success: true,
      subscriptions: subscriptions
    });

  } catch (error) {
    console.error('[ANONYMOUS SUBSCRIPTIONS ERROR]', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  createAnonymousSubscription,
  handleAnonymousSubscriptionWebhook,
  getAnonymousSubscriptions
};
