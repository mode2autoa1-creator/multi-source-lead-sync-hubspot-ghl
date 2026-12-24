// Everything that changes per client lives here. The n8n Code nodes carry a copy
// of this object with the real IDs (see docs/SETUP.md); the repository keeps placeholders.
module.exports = {
  business: { name: 'Harbor Realty' }, // fictional agency
  hubspot: {
    pipelineId: 'YOUR_PIPELINE_ID',            // e.g. "default"
    stages: { new: 'YOUR_STAGE_NEW_ID' },      // internal id of the first stage, "New"
    closedStages: ['closedwon', 'closedlost'], // a deal in these stages is not "open"
    owners: ['YOUR_OWNER_ID'],                 // HubSpot owner ids; new leads are split between them
    telegramIdProperty: 'telegram_id',         // contact property, single-line text, unique values
    leadChannelProperty: 'lead_chanel',        // contact property; internal name exactly as created in HubSpot
    leadChannelValues: { website: 'Website', telegram: 'Telegram', ghl: 'GHL' }, // dropdown values, case matters
  },
  ghl: {
    locationId: 'YOUR_GHL_LOCATION_ID', // only contacts of this sub-account are accepted
    syncTag: 'hubspot_sync',            // GoHighLevel sends a contact only when this tag is added
  },
  channels: ['website', 'telegram', 'ghl'],
  channelLabels: { website: 'Website', telegram: 'Telegram', ghl: 'GoHighLevel' },
  callbackMinutes: 5,
  defaultRegionCode: '+1',  // used when a phone number has no country code
  nationalNumberLength: 10, // digits of a phone number in that region, without the country code
  limits: {
    perSenderPer10Min: 5,        // website: per IP address; GoHighLevel: per contact
    perTelegramUserPer10Min: 10,
  },
};
