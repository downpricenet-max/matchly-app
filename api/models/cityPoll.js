import mongoose from 'mongoose';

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

const CityPollVote =
  mongoose.models.CityPollVote ||
  mongoose.model('CityPollVote', cityPollVoteSchema);

export default CityPollVote;
