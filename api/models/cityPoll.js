import mongoose from 'mongoose';

const cityPollVoteSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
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

cityPollVoteSchema.index({ userId: 1, city: 1 }, { unique: true });

const CityPollVote =
  mongoose.models.CityPollVote ||
  mongoose.model('CityPollVote', cityPollVoteSchema);

export default CityPollVote;
