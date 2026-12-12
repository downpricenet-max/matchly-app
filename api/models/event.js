const mongoose = require('mongoose');

const eventSchema = new mongoose.Schema({
  title: { type: String, required: true },             // напр. "ВРАЦА — Пролетна Matchly среща"
  city: { type: String, required: true, index: true },  // "Враца", "София", "Пловдив"...
  venue: { type: String, required: true },             // напр. "Ресторант-градина, гр. Враца"
  dateText: { type: String, required: true },          // напр. "21 Март, Събота • 19:30 ч."
  eventDate: { type: Date, required: true },
  description: { type: String, required: true },       // кратко описание на картата
  fullDescription: { type: String, default: '' },      // подробно описание, програма и коверт
  priceInfo: { type: String, default: '' },            // напр. "35 лв. (коверт + организация)"
  maxSpots: { type: Number, default: 30 },
  maxMen: { type: Number, default: 15 },
  maxWomen: { type: Number, default: 15 },
  attendees: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }
}, { timestamps: true });

module.exports = mongoose.model('Event', eventSchema);