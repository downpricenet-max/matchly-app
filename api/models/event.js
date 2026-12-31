import { Router } from 'express';
import Event from '../models/event.js';
import User from '../models/user.js';
import CityPollVote from '../models/cityPoll.js';

const router = Router();
// Автоматично премахва стария индекс userId_1 (за 1 глас), за да работи множественият избор
CityPollVote.collection.dropIndex('userId_1').catch(() => {});

async function resolveUser(req) {
  if (req.user) {
    if (req.user.role) return req.user;
    if (req.user._id || req.user.id) {
      return User.findById(req.user._id || req.user.id);
    }
  }

  const userId =
    req.body?.userId ||
    req.body?.createdBy ||
    req.query?.userId ||
    req.headers['x-user-id'];

  if (userId) {
    return User.findById(userId);
  }

  return null;
}

async function requireEventEditor(req, res, next) {
  try {
    const user = await resolveUser(req);
    if (!user) {
      return res.status(401).json({ message: 'Необходима е автентикация.' });
    }
    if (!['admin', 'event_editor'].includes(user.role)) {
      return res.status(403).json({
        message: 'Нямаш права да създаваш или редактираш събития.',
      });
    }
    req.actorUser = user;
    next();
  } catch (err) {
    console.error('Role check error:', err);
    res.status(500).json({ message: 'Грешка при проверка на правата.' });
  }
}

router.post('/city-poll', async (req, res) => {
  try {
    const { city, selected } = req.body || {};

    if (!city || typeof city !== 'string' || !city.trim()) {
      return res.status(400).json({ message: 'Моля, избери град.' });
    }

    const resolvedUser = await resolveUser(req);
    const voterId = resolvedUser?._id
      ? String(resolvedUser._id)
      : req.body?.userId
      ? String(req.body.userId).trim()
      : '';

    if (!voterId) {
      return res.status(400).json({ message: 'Липсва идентификатор на потребителя.' });
    }

    const cleanCity = city.trim();
    const query = { userId: voterId, city: cleanCity };

    if (selected === false) {
      await CityPollVote.deleteOne(query);
      return res.status(200).json({
        success: true,
        selected: false,
        city: cleanCity,
      });
    }

    if (selected === true) {
      const vote = await CityPollVote.findOneAndUpdate(
        query,
        { $setOnInsert: { userId: voterId, city: cleanCity } },
        { upsert: true, new: true }
      );
      return res.status(200).json({
        success: true,
        selected: true,
        vote,
      });
    }

    const existing = await CityPollVote.findOne(query);
    if (existing) {
      await CityPollVote.deleteOne({ _id: existing._id });
      return res.status(200).json({
        success: true,
        selected: false,
        city: cleanCity,
      });
    }

    const vote = await CityPollVote.create(query);
    return res.status(200).json({
      success: true,
      selected: true,
      vote,
    });
  } catch (err) {
    console.error('POST /events/city-poll error:', err);
    return res.status(500).json({ message: 'Грешка при запис на гласа.' });
  }
});

router.get('/city-poll/results', async (req, res) => {
  try {
    const results = await CityPollVote.aggregate([
      {
        $group: {
          _id: '$city',
          votes: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          city: '$_id',
          votes: 1,
        },
      },
      { $sort: { votes: -1, city: 1 } },
    ]);

    const totalVotes = results.reduce((sum, item) => sum + item.votes, 0);

    return res.status(200).json({
      totalVotes,
      results,
    });
  } catch (err) {
    console.error('GET /events/city-poll/results error:', err);
    return res.status(500).json({ message: 'Грешка при зареждане на резултатите.' });
  }
});

router.get('/', async (req, res) => {
  try {
    const filter = {};
    if (req.query.city && req.query.city !== 'Всички') {
      filter.city = req.query.city.trim();
    }

    const events = await Event.find(filter)
      .sort({ eventDate: 1, createdAt: -1 })
      .populate('attendees', 'imageUrls gender');

    res.json(events);
  } catch (err) {
    console.error('GET /events error:', err);
    res.status(500).json({ message: 'Грешка при зареждане на събитията.' });
  }
});

router.post('/', requireEventEditor, async (req, res) => {
  try {
    const {
      title,
      city,
      venue,
      dateText,
      eventDate,
      description,
      fullDescription,
      priceInfo,
      maxSpots,
      maxMen,
      maxWomen,
    } = req.body;

    if (!title || !city || !venue || !dateText || !eventDate || !description) {
      return res.status(400).json({
        message: 'Липсват задължителни полета за събитието.',
      });
    }

    const newEvent = new Event({
      title: title.trim(),
      city: city.trim(),
      venue: venue.trim(),
      dateText: dateText.trim(),
      eventDate: new Date(eventDate),
      description: description.trim(),
      fullDescription: (fullDescription || '').trim(),
      priceInfo: (priceInfo || '').trim(),
      maxSpots: Number(maxSpots) || 30,
      maxMen: Number(maxMen) || 15,
      maxWomen: Number(maxWomen) || 15,
      createdBy: req.actorUser._id,
    });

    await newEvent.save();
    res.status(201).json(newEvent);
  } catch (err) {
    console.error('POST /events error:', err);
    res.status(500).json({ message: 'Грешка при създаване на събитие.' });
  }
});

router.put('/:id', requireEventEditor, async (req, res) => {
  try {
    const updateData = { ...req.body };
    delete updateData.attendees;
    delete updateData.createdBy;

    if (updateData.eventDate) {
      updateData.eventDate = new Date(updateData.eventDate);
    }
    if (updateData.maxSpots !== undefined) {
      updateData.maxSpots = Number(updateData.maxSpots);
    }
    if (updateData.maxMen !== undefined) {
      updateData.maxMen = Number(updateData.maxMen);
    }
    if (updateData.maxWomen !== undefined) {
      updateData.maxWomen = Number(updateData.maxWomen);
    }

    const updated = await Event.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
      runValidators: true,
    });

    if (!updated) {
      return res.status(404).json({ message: 'Събитието не е намерено.' });
    }

    res.json(updated);
  } catch (err) {
    console.error('PUT /events/:id error:', err);
    res.status(500).json({ message: 'Грешка при редакция на събитие.' });
  }
});

router.post('/:id/rsvp', async (req, res) => {
  try {
    const user = await resolveUser(req);
    if (!user) {
      return res.status(401).json({ message: 'Потребителят не е намерен.' });
    }

    const event = await Event.findById(req.params.id).populate(
      'attendees',
      'gender'
    );
    if (!event) {
      return res.status(404).json({ message: 'Събитието не е намерено.' });
    }

    const userIdStr = String(user._id);
    const existingIndex = event.attendees.findIndex(
      (att) => String(att._id || att) === userIdStr
    );

    if (existingIndex !== -1) {
      event.attendees.splice(existingIndex, 1);
      await event.save();
      return res.json({
        attending: false,
        message: 'Отписа се от събитието.',
        event,
      });
    }

    if (event.attendees.length >= event.maxSpots) {
      return res.status(400).json({
        message: 'Няма свободни места за това събитие.',
      });
    }

    const isMan = user.gender === 'Men' || user.gender === 'Male';
    const isWoman = user.gender === 'Women' || user.gender === 'Female';

    if (isMan && event.maxMen > 0) {
      const currentMen = event.attendees.filter(
        (att) => att.gender === 'Men' || att.gender === 'Male'
      ).length;
      if (currentMen >= event.maxMen) {
        return res.status(400).json({
          message: 'Местата за мъже в това събитие са запълнени.',
        });
      }
    }

    if (isWoman && event.maxWomen > 0) {
      const currentWomen = event.attendees.filter(
        (att) => att.gender === 'Women' || att.gender === 'Female'
      ).length;
      if (currentWomen >= event.maxWomen) {
        return res.status(400).json({
          message: 'Местата за жени в това събитие са запълнени.',
        });
      }
    }

    event.attendees.push(user._id);
    await event.save();

    res.json({
      attending: true,
      message: 'Успешно се записа за събитието!',
      event,
    });
  } catch (err) {
    console.error('POST /events/:id/rsvp error:', err);
    res.status(500).json({ message: 'Грешка при записване за събитие.' });
  }
});
router.delete('/:id', requireEventEditor, async (req, res) => {
  try {
    const deleted = await Event.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: 'Събитието не е намерено.' });
    }
    res.json({ message: 'Събитието е изтрито успешно.', id: deleted._id });
  } catch (err) {
    console.error('DELETE /events/:id error:', err);
    res.status(500).json({ message: 'Грешка при изтриване на събитие.' });
  }
});



export default router;
