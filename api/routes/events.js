const express = require('express');
const router = express.Router();
const Event = require('../models/event');
const User = require('../models/user');

// Помощна функция: взима потребителя от Bearer token, req.user или req.body/req.query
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

// Middleware за проверка дали потребителят може да качва и редактира събития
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

// GET /api/events?city=Враца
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

// POST /api/events (само за admin и event_editor)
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

// PUT /api/events/:id (само за admin и event_editor)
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

// POST /api/events/:id/rsvp — записване или отписване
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

    // Ако вече е записан — отписваме го
    if (existingIndex !== -1) {
      event.attendees.splice(existingIndex, 1);
      await event.save();
      return res.json({
        attending: false,
        message: 'Отписа се от събитието.',
        event,
      });
    }

    // Проверка за общ лимит на местата
    if (event.attendees.length >= event.maxSpots) {
      return res.status(400).json({
        message: 'Няма свободни места за това събитие.',
      });
    }

    // Проверка за баланс по пол (ако в User модела полът е "Men" или "Women")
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
// DELETE /api/events/:id (само за admin и event_editor)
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

module.exports = router;
