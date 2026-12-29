const mongoose = require('mongoose');

const cityPollVoteSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    city: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { timestamps: true }
);

module.exports =
  mongoose.models.CityPollVote ||
  mongoose.model('CityPollVote', cityPollVoteSchema);