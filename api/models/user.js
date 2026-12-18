import mongoose from 'mongoose';
import bcrypt from 'bcrypt';

const { Schema } = mongoose;

// Define the user schema
const userSchema = new Schema({
  firstName: {
    type: String,
    required: true,
  },
  lastName: {
    type: String,
  },
  email: {
    type: String,
    required: true,
    unique: true,
  },
  password: {
    type: String,
    required: true,
  },
  gender: {
    type: String,
    required: true,
    index: true,
  },
  dateOfBirth: {
    type: String,
    required: true,
  },
  type: {
    type: String,
    required: true,
  },
  location: {
    type: String,
    required: true,
  },
  fcmToken: {
    type: String,
    default: '',
  },
  hmsToken: {
    type: String,
    default: '',
  },
  resetPasswordCode: {
    type: String,
    default: '',
  },
  resetPasswordExpires: {
    type: Date,
    default: null,
  },
  // --- НОВИ ПОЛЕТА ЗА събития ---
  role: {
    type: String,
    enum: ['user', 'event_editor', 'admin'],
    default: 'user',
  },
  // --- НОВИ ПОЛЕТА ЗА ВИСОЧИНА И РАБОТА ---
  height: {
    type: String,
    default: '',
  },
  occupation: {
    type: String,
    default: '',
  },
  // --- ПОЛЕ ЗА ИНТЕРЕСИ ---
  interests: {
    type: [String],
    default: [],
  },
  // Настроения---
  mood: {
    type: String,
  },
  hometown: {
    type: String,
    default: '',
  },
  datingPreferences: [
    {
      type: String,
    },
  ],
  lookingFor: {
    type: String,
    required: true,
  },
  imageUrls: [
    {
      type: String, // Store URLs of profile pictures
    },
  ],
  prompts: [
    {
      question: {
        type: String,
        required: true,
      },
      answer: {
        type: String,
        required: true,
      },
    },
  ],
  likedProfiles: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  ],
  receivedLikes: [
    {
      userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
      },
      image: {
        type: String,
        required: true,
      },
      comment: {
        type: String,
      },
    },
  ],
  matches: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  ],
  lastLogin: {
    type: Date,
    default: Date.now,
  },
  lastActive: {
    type: Date,
    default: Date.now,
  },
  visibility: {
    type: String,
    enum: ['public', 'hidden'],
    default: 'public',
  },
  blockedUsers: [
    {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  ],
  notificationPreferences: {
    // Define notification preferences here
  },
  // --- ПОЛЕТА ЗА РЕКЛАМИ И ЕЖЕДНЕВНИ ПРЕДЛОЖЕНИЯ ---
  extraMatchesUnlocked: {
    type: Number,
    default: 0,
  },
  lastExtraMatchDate: {
    type: String,
    default: '',
  },
  extraCooldownEndTime: {
    type: Number,
    default: null,
  },
  extraMatches: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  ],
  dailyMatches: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  ],
  chatLastReadAt: {
    type: Map,
    of: Date,
    default: {},
  },
  lastMatchDate: {
    type: String,
    default: '',
  },
  // --- ПОЛЕТА ЗА ZITORA (ЕЗИ / ТУРА) ---
  zitoraTossCount: {
    type: Number,
    default: 0,
  },
  lastZitoraTossDate: {
    type: String,
    default: '',
  },
});

userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) {
    return next();
  }
  try {
    const saltRounds = 10;
    this.password = await bcrypt.hash(this.password, saltRounds);
    next();
  } catch (err) {
    next(err);
  }
});

// Create the User model
const User = mongoose.model('User', userSchema);

export default User;
