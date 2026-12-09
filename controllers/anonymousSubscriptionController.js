const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const TRIAL_DAYS = 5;
const SUBSCRIPTION_PRICE = 340; // 340₽ per month

// Create anonymous subscription payment
async function createAnonymousSubscription(req, res) {
  try {
    const { name, company, phone, email, getDataOnly } = req.body;

    // Validation
    if (!name || !company || !phone) {
      return res.status(400).json({ error: 'Name, company and phone are required' });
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

    // Always create subscription record first to get consistent ID
    const subscription = await prisma.anonymousSubscription.create({
      data: {
        name: name.trim(),
        company: company.trim(),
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

    // If getDataOnly flag is set, return payment data without creating CloudPayments subscription
    if (getDataOnly) {
      const invoiceId = `anon_${subscription.id}`;
      const description = 'Хостинг + сопровождение — подписка';

      const cloudPaymentsDataForWidget = {
        PublicId: publicId,
        Description: description,
        Amount: 1, // 1₽ for card binding (auth)
        Currency: 'RUB',
        InvoiceId: invoiceId,
        AccountId: subscription.id, // Use subscription ID as AccountId
        Email: email || undefined,
        Phone: phone,
        Name: name,
        RequireConfirmation: true,
        TrialPeriod: TRIAL_DAYS,
        Recurrent: {
          Interval: 'Month',
          Period: 1,
          amount: SUBSCRIPTION_PRICE, // 149₽ in rubles (not kopecks)
          startDate: new Date(Date.now() + (TRIAL_DAYS * 24 * 60 * 60 * 1000)).toISOString().split('T')[0]
        }
      };

      return res.json({
        success: true,
        cloudPayments: cloudPaymentsDataForWidget,
        subscriptionId: subscription.id,
        trialDays: TRIAL_DAYS,
        price: SUBSCRIPTION_PRICE
      });
    }

    // For non-getDataOnly, subscription is already created above
    // Continue with existing logic for creating CloudPayments subscription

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
        amount: SUBSCRIPTION_PRICE, // 149₽ in rubles (not kopecks)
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

// Create actual subscription after card authorization
async function createAnonymousSubscriptionAfterAuth(req, res) {
  try {
    const { subscriptionId, cardToken, name, phone, email } = req.body;

    if (!subscriptionId || !cardToken) {
      return res.status(400).json({ error: 'Subscription ID and card token are required' });
    }

    // Find the subscription
    const subscription = await prisma.anonymousSubscription.findUnique({
      where: { id: subscriptionId }
    });

    if (!subscription) {
      return res.status(404).json({ error: 'Subscription not found' });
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

    // Create subscription in CloudPayments
    const now = new Date();
    const trialEndsAt = new Date(now.getTime() + (TRIAL_DAYS * 24 * 60 * 60 * 1000));
    const subscriptionEndsAt = new Date(trialEndsAt.getTime() + (30 * 24 * 60 * 60 * 1000));

    // Чек для первого платежа
    const firstPaymentReceipt = {
      Items: [{
        Label: 'Хостинг + сопровождение',
        Price: 1 * 100, // 1 рубль в копейках
        Quantity: 1,
        Amount: 1 * 100,
        Vat: 20,
        PaymentMethodType: 1,
        PaymentObject: 1
      }],
      TaxationSystem: 2,
      Email: email || subscription.email || undefined
    };

    // Чек для регулярных платежей
    const recurrentPaymentReceipt = {
      Items: [{
        Label: 'Хостинг + сопровождение',
        Price: SUBSCRIPTION_PRICE * 100, // 34000 копеек = 340₽ (for receipt)
        Quantity: 1,
        Amount: SUBSCRIPTION_PRICE * 100,
        Vat: 20,
        PaymentMethodType: 1,
        PaymentObject: 1
      }],
      TaxationSystem: 2,
      Email: email || subscription.email || undefined
    };

    const cloudPaymentsData = {
      Token: cardToken,
      AccountId: subscriptionId,
      Email: email || subscription.email || undefined,
      Description: `Подписка Хостинг + сопровождение для ${name || subscription.name}`,
      Amount: 1, // 1₽ for card binding
      Currency: 'RUB',
      RequireConfirmation: false,
      StartDate: now,
      TrialPeriod: TRIAL_DAYS,
      CustomerReceipt: firstPaymentReceipt,
      CloudPayments: {
        recurrent: {
          interval: 'Month',
          period: 1,
          customerReceipt: recurrentPaymentReceipt
        }
      }
    };

    console.log('[ANONYMOUS SUBSCRIPTION] Creating CloudPayments subscription:', {
      subscriptionId: subscriptionId,
      hasCardToken: !!cardToken
    });

    // Make request to CloudPayments API
    const response = await fetch('https://api.cloudpayments.ru/subscriptions/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${Buffer.from(`${publicId}:${apiSecret}`).toString('base64')}`
      },
      body: JSON.stringify(cloudPaymentsData)
    });

    const result = await response.json();

    if (result.Success) {
      // Update subscription with CloudPayments ID
      await prisma.anonymousSubscription.update({
        where: { id: subscriptionId },
        data: {
          status: 'active',
          cloudPaymentsSubscriptionId: result.Model.Id.toString(),
          cloudPaymentsTransactionId: result.Model.TransactionId || null,
          lastPaymentAt: new Date()
        }
      });

      console.log('[ANONYMOUS SUBSCRIPTION] CloudPayments subscription created:', {
        subscriptionId: subscriptionId,
        cloudPaymentsId: result.Model.Id
      });

      return res.json({
        success: true,
        cloudPaymentsSubscriptionId: result.Model.Id,
        message: 'Subscription created successfully'
      });
    } else {
      console.error('[ANONYMOUS SUBSCRIPTION] CloudPayments API error:', result);
      return res.status(500).json({ 
        error: 'Failed to create CloudPayments subscription',
        details: result.Message || 'Unknown error'
      });
    }

  } catch (error) {
    console.error('[ANONYMOUS SUBSCRIPTION AFTER AUTH ERROR]', error);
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
  createAnonymousSubscriptionAfterAuth,
  handleAnonymousSubscriptionWebhook,
  getAnonymousSubscriptions
};
