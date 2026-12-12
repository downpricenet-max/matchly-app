import mongoose from 'mongoose';

const eventSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    city: { type: String, required: true, index: true },
    venue: { type: String, required: true },
    dateText: { type: String, required: true },
    eventDate: { type: Date, required: true },
    description: { type: String, required: true },
    fullDescription: { type: String, default: '' },
    priceInfo: { type: String, default: '' },
    maxSpots: { type: Number, default: 30 },
    maxMen: { type: Number, default: 15 },
    maxWomen: { type: Number, default: 15 },
    attendees: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  { timestamps: true }
);

const Event = mongoose.model('Event', eventSchema);

export default Event;
