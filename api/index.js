import React, { useState, useEffect, useContext } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  Pressable,
  Image,
  Alert,
  ActivityIndicator,
  Modal,
  TextInput,
  Platform,
  LayoutAnimation,
  UIManager,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { jwtDecode } from 'jwt-decode';
import axios from 'axios';
import { launchImageLibrary } from 'react-native-image-picker';
import { useNavigation } from '@react-navigation/native';
import { API_URL } from '../api/config';
import { AuthContext } from '../AuthContext';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const BULGARIAN_PROVINCES = [
  'Благоевград',
  'Бургас',
  'Варна',
  'Велико Търново',
  'Видин',
  'Враца',
  'Габрово',
  'Добрич',
  'Кърджали',
  'Кюстендил',
  'Ловеч',
  'Монтана',
  'Пазарджик',
  'Перник',
  'Плевен',
  'Пловдив',
  'Разград',
  'Русе',
  'Силистра',
  'Сливен',
  'Смолян',
  'София (столица)',
  'София област',
  'Стара Загора',
  'Търговище',
  'Хасково',
  'Шумен',
  'Ямбол',
];

const PROMPT_TOPICS = [
  {
    id: 'ideal_date',
    title: 'Идеална среща',
    question: 'Идеалната първа среща за мен е...',
    options: [
      'Ресторант',
      'Концерт',
      'Разходка в парка',
      'Кафе и дълъг разговор',
      'Кино или театър',
    ],
  },
  {
    id: 'little_joy',
    title: 'Малка радост',
    question: 'Малка радост в ежедневието ми е...',
    options: [
      'Сутрешно кафе на спокойствие',
      'Любима песен на слушалки',
      'Хубава книга или сериал',
      'Вкусен десерт без угризения',
      'Топъл душ и пълна тишина',
    ],
  },
  {
    id: 'weekend_vibe',
    title: 'Уикенд вайб',
    question: 'През уикенда най-много ми се прави...',
    options: [
      'Разходка към реката',
      'Кратка екскурзия извън града',
      'Мързелив ден у дома',
      'Среща с приятели навън',
      'Разходка в планината',
    ],
  },
];

const ProfileScreen = () => {
  const navigation = useNavigation();
  const { setToken } = useContext(AuthContext) || {};

  const [userId, setUserId] = useState('');
  const [userData, setUserData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [imageUrls, setImageUrls] = useState([]);

  // Модал за редакция на височина и работа
  const [modalVisible, setModalVisible] = useState(false);
  const [editFieldKey, setEditFieldKey] = useState('');
  const [editFieldTitle, setEditFieldTitle] = useState('');
  const [editFieldValue, setEditFieldValue] = useState('');

  // Модал за избор на област (28 български области)
  const [provinceModalVisible, setProvinceModalVisible] = useState(false);

  const [showAllInterests, setShowAllInterests] = useState(false);

  // Модал за редакция на промптовете
  const [activePromptTopic, setActivePromptTopic] = useState(null);
  const [promptAnswerInput, setPromptAnswerInput] = useState('');

  // Акордеони
  const [isLookingForAccordionOpen, setIsLookingForAccordionOpen] = useState(false);
  const [isDatingPrefAccordionOpen, setIsDatingPrefAccordionOpen] = useState(false);
  const [isMoodAccordionOpen, setIsMoodAccordionOpen] = useState(false);

  const suggestedInterests = [
    '☕ Сутрешно кафе', '✈️ Пътешествия', '🏔️ Планини', '🌊 Море и плаж',
    '🎵 Музика & Концерти', '🍕 Кулинария', '🍷 Вино дегустации', '📚 Четене',
    '🏋️ Фитнес & Спорт', '🧘 Йога', '🎬 Кино & Филми', '🎮 Видео игри',
    '🐾 Домашни любимци', '🍣 Суши маняк', '📸 Фотография', '🎨 Изкуство'
  ];

  const lookingForOptions = [
    { label: 'Сериозна връзка', icon: 'heart' },
    { label: 'Нови приятели', icon: 'people' },
    { label: 'Забавление', icon: 'beer' },
    { label: 'Секс без обвързване', icon: 'flame' },
    { label: 'Кафе и среща', icon: 'cafe' },
    { label: 'Все още не знам', icon: 'compass' },
  ];

  const datingPreferenceOptions = [
    { value: 'Men', label: 'Мъже', icon: 'man' },
    { value: 'Women', label: 'Жени', icon: 'woman' },
    { value: 'Everyone', label: 'Всички', icon: 'people' },
  ];

  const moodOptions = [
    { text: '☕ Отворен/а за среща за кафе', emoji: '☕' },
    { text: '🧭 Търся компания за приключения', emoji: '🧭' },
    { text: '💬 В настроение за интересни разговори', emoji: '💬' },
    { text: '✨ Искам да споделя уикенда с някого', emoji: '✨' },
    { text: '😄 Имам нужда от хумор', emoji: '😄' },
    { text: '🔥 Готов за флирт и усмивки', emoji: '🔥' },
    { text: '🎵 Слушам нова музика', emoji: '🎵' },
    { text: '🌳 На разходка в парка', emoji: '🌳' },
  ];

  const userInterests = userData?.interests || [];
  const userPrompts = Array.isArray(userData?.prompts) ? userData.prompts : [];

  const currentProvince =
    userData?.hometown ||
    (typeof userData?.location === 'string'
      ? userData.location
      : userData?.location?.city || '');

  useEffect(() => {
    const fetchUser = async () => {
      try {
        const token = await AsyncStorage.getItem('token');
        if (token) {
          const decodedToken = jwtDecode(token);
          setUserId(decodedToken.userId);
          fetchUserData(decodedToken.userId);
        }
      } catch (error) {
        console.error('Error fetching token:', error);
      }
    };
    fetchUser();
  }, []);

  const fetchUserData = async (id) => {
    try {
      setLoading(true);
      const response = await axios.get(`${API_URL}/users/${id}`);
      const user = response.data.user;
      setUserData(user);
      setImageUrls(user.imageUrls || []);
    } catch (error) {
      console.error('Error fetching user data:', error);
    } finally {
      setLoading(false);
    }
  };

  const uploadImageToCloudinaryBackend = async (asset) => {
    const uri = asset?.uri;
    if (!uri) return null;

    if (uri.startsWith('http://') || uri.startsWith('https://')) {
      return uri;
    }

    const formData = new FormData();
    formData.append('image', {
      uri,
      type: asset.type || 'image/jpeg',
      name: asset.fileName || `profile_${Date.now()}.jpg`,
    });

    const response = await fetch(`${API_URL}/upload`, {
      method: 'POST',
      body: formData,
    });

    const rawText = await response.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      throw new Error(rawText || 'Сървърът върна невалиден отговор');
    }

    if (!response.ok || !data?.url) {
      throw new Error(data?.message || 'Неуспешно качване на снимката');
    }

    return data.url;
  };

  const handleSelectProvince = async (provinceName) => {
    setProvinceModalVisible(false);
    const updatedData = { ...userData, hometown: provinceName };
    setUserData(updatedData);

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        hometown: provinceName,
      });
    } catch (error) {
      console.error('Грешка при обновяване на областта:', error);
      Alert.alert('Грешка', 'Неуспешно обновяване на областта.');
    }
  };

  const openEditModal = (field, title, currentVal) => {
    setEditFieldKey(field);
    setEditFieldTitle(title);
    setEditFieldValue(currentVal || '');
    setModalVisible(true);
  };

  const handleSaveField = async () => {
    try {
      const cleanedValue = editFieldValue.trim();
      const updatedData = { ...userData, [editFieldKey]: cleanedValue };
      setUserData(updatedData);
      setModalVisible(false);

      await axios.put(`${API_URL}/update-profile/${userId}`, {
        [editFieldKey]: cleanedValue,
      });
    } catch (error) {
      console.error('Грешка при обновяване:', error);
      Alert.alert('Грешка', 'Неуспешно обновяване на данните.');
    }
  };

  const openPromptEditor = (topic) => {
    const existing = userPrompts.find((p) => p?.question === topic.question);
    setActivePromptTopic(topic);
    setPromptAnswerInput(existing?.answer || '');
  };

  const handleSavePromptAnswer = async (newAnswerText) => {
    if (!activePromptTopic) return;
    const cleanAnswer = (newAnswerText ?? '').trim();

    const withoutCurrent = userPrompts.filter(
      (p) => p?.question !== activePromptTopic.question
    );

    const updatedPrompts = cleanAnswer
      ? [...withoutCurrent, { question: activePromptTopic.question, answer: cleanAnswer }]
      : withoutCurrent;

    setUserData({ ...userData, prompts: updatedPrompts });
    setActivePromptTopic(null);
    setPromptAnswerInput('');

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        prompts: updatedPrompts,
      });
    } catch (error) {
      console.error('Грешка при обновяване на промптовете:', error);
      Alert.alert('Грешка', 'Неуспешно запазване на промпта.');
    }
  };

  const handleToggleInterest = async (interest) => {
    let updatedInterests;
    if (userInterests.includes(interest)) {
      updatedInterests = userInterests.filter((i) => i !== interest);
    } else {
      if (userInterests.length >= 8) {
        Alert.alert('Лимит', 'Можете да изберете максимум 8 интереса.');
        return;
      }
      updatedInterests = [...userInterests, interest];
    }

    const updatedData = { ...userData, interests: updatedInterests };
    setUserData(updatedData);

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        interests: updatedInterests,
      });
    } catch (error) {
      console.error('Грешка при обновяване на интересите:', error);
    }
  };

  const handleSelectLookingFor = async (optionLabel) => {
    const updatedData = { ...userData, lookingFor: optionLabel };
    setUserData(updatedData);

    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsLookingForAccordionOpen(false);

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        lookingFor: optionLabel,
      });
    } catch (error) {
      console.error("Грешка при обновяване на 'За какво съм тук?':", error);
    }
  };

  const toggleLookingForAccordion = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsLookingForAccordionOpen(!isLookingForAccordionOpen);
  };

  const toggleDatingPrefAccordion = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsDatingPrefAccordionOpen(!isDatingPrefAccordionOpen);
  };

  const handleToggleDatingPreference = async (prefValue) => {
    const currentPrefs = Array.isArray(userData?.datingPreferences)
      ? userData.datingPreferences
      : [];

    let updatedPrefs;
    if (prefValue === 'Everyone') {
      updatedPrefs = currentPrefs.includes('Everyone') ? [] : ['Everyone'];
    } else {
      const withoutEveryone = currentPrefs.filter((item) => item !== 'Everyone');
      updatedPrefs = withoutEveryone.includes(prefValue)
        ? withoutEveryone.filter((item) => item !== prefValue)
        : [...withoutEveryone, prefValue];
    }

    const updatedData = { ...userData, datingPreferences: updatedPrefs };
    setUserData(updatedData);

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        datingPreferences: updatedPrefs,
      });
    } catch (error) {
      console.error('Грешка при обновяване на предпочитанията за срещи:', error);
      Alert.alert('Грешка', 'Неуспешно обновяване на предпочитанията.');
    }
  };

  const handleSelectMood = async (moodText) => {
    const updatedData = { ...userData, mood: moodText };
    setUserData(updatedData);

    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsMoodAccordionOpen(false);

    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        mood: moodText,
      });
    } catch (error) {
      console.error('Грешка при обновяване на настроението:', error);
    }
  };

  const toggleMoodAccordion = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setIsMoodAccordionOpen(!isMoodAccordionOpen);
  };

  const handlePickImage = () => {
    if (uploadingPhoto) return;
    const realImages = imageUrls.filter((img) => img && img.trim() !== '');

    if (realImages.length >= 6) {
      Alert.alert('Лимит', 'Можете да добавите максимум 6 снимки.');
      return;
    }

    const options = {
      mediaType: 'photo',
      quality: 0.75,
      maxWidth: 1080,
      maxHeight: 1080,
    };

    launchImageLibrary(options, async (response) => {
      if (response.didCancel) {
        console.log('Потребителят затвори галерията');
      } else if (response.errorCode) {
        console.log('Грешка при избор на снимка: ', response.errorMessage);
      } else if (response.assets && response.assets.length > 0) {
        const asset = response.assets[0];
        if (!asset?.uri) return;

        setUploadingPhoto(true);
        try {
          const cloudUrl = await uploadImageToCloudinaryBackend(asset);
          if (!cloudUrl) return;

          const currentRealImages = imageUrls.filter((img) => img && img.trim() !== '');
          const updatedImages = [...currentRealImages, cloudUrl];

          setImageUrls(updatedImages);
          updateImagesInBackend(updatedImages);
        } catch (error) {
          console.error('Грешка при качване на снимка:', error);
          Alert.alert(
            'Грешка при качване',
            error?.message || 'Неуспешно качване на снимката към Cloudinary.'
          );
        } finally {
          setUploadingPhoto(false);
        }
      }
    });
  };

  const handlePhotoPress = (index) => {
    Alert.alert(
      'Управление на снимка',
      'Какво искате да направите с тази снимка?',
      [
        index !== 0 ? { text: 'Направи основна', onPress: () => handleMakePrimary(index) } : null,
        { text: 'Изтрий', style: 'destructive', onPress: () => handleDeletePhoto(index) },
        { text: 'Отказ', style: 'cancel' },
      ].filter(Boolean)
    );
  };

  const handleMakePrimary = (index) => {
    const realImages = imageUrls.filter((img) => img && img.trim() !== '');
    const updatedImages = [...realImages];
    const selectedImage = updatedImages.splice(index, 1)[0];
    updatedImages.unshift(selectedImage);
    setImageUrls(updatedImages);
    updateImagesInBackend(updatedImages);
  };

  const handleDeletePhoto = (indexToDelete) => {
    const realImages = imageUrls.filter((img) => img && img.trim() !== '');

    if (realImages.length <= 1) {
      Alert.alert('Внимание', 'Трябва да имате поне една снимка в профила си!');
      return;
    }

    const updatedImages = realImages.filter((_, index) => index !== indexToDelete);
    setImageUrls(updatedImages);
    updateImagesInBackend(updatedImages);
  };

  const updateImagesInBackend = async (newImages) => {
    try {
      await axios.put(`${API_URL}/update-profile/${userId}`, {
        imageUrls: newImages,
      });
    } catch (error) {
      console.error('Грешка при обновяване на снимките в базата:', error);
    }
  };

  const calculateAge = (dob) => {
    if (!dob) return '';
    const birthDate = new Date(dob);
    if (isNaN(birthDate.getTime())) {
      const parts = dob.split(/[-./]/);
      if (parts.length === 3) {
        const yearPart = parts.find((p) => p.length === 4);
        if (yearPart) {
          const age = new Date().getFullYear() - parseInt(yearPart, 10);
          return isNaN(age) ? '' : age;
        }
      }
      return '';
    }

    const today = new Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    const m = today.getMonth() - birthDate.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
      age--;
    }
    return isNaN(age) ? '' : age;
  };

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#1a1625' }}>
        <ActivityIndicator size="large" color="#9b51e0" />
      </View>
    );
  }

  const realImages = imageUrls.filter((img) => img && img.trim() !== '');
  const primaryImage = realImages.length > 0 ? realImages[0] : 'https://via.placeholder.com/150';

  const totalSlots = 6;
  const slots = Array(totalSlots).fill(null);
  realImages.forEach((uri, idx) => {
    if (idx < totalSlots) slots[idx] = uri;
  });

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: '#1a1625' }}
      contentContainerStyle={{ padding: 15, paddingTop: Platform.OS === 'ios' ? 50 : 40 }}
    >
      {/* Хедър */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <Pressable
          onPress={() => navigation.navigate('UserProfile', { userId })}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}
        >
          <Image
            source={{ uri: primaryImage }}
            style={{ width: 65, height: 65, borderRadius: 32.5, borderWidth: 2, borderColor: '#9b51e0' }}
          />
          <View>
            <Text style={{ fontSize: 22, fontWeight: 'bold', color: '#fff' }}>
              {userData?.firstName || 'Потребител'}
              {calculateAge(userData?.dateOfBirth) !== '' ? `, ${calculateAge(userData?.dateOfBirth)}` : ''}
            </Text>
            <Text style={{ fontSize: 13, color: '#b0a8c0' }}>Преглед на профила ›</Text>
          </View>
        </Pressable>

        <View style={{ paddingVertical: 5, paddingHorizontal: 5 }}>
          <Text style={{ fontSize: 22, fontWeight: '900', fontStyle: 'italic', letterSpacing: 0.5 }}>
            <Text style={{ color: '#9b51e0' }}>m</Text>
            <Text style={{ color: '#ffffff' }}>atchly</Text>
          </Text>
        </View>
      </View>

      {/* Бързи тагове */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexDirection: 'row', marginBottom: 25 }}>
        <Pressable onPress={() => setProvinceModalVisible(true)} style={styles.chip}>
          <Ionicons name="location-outline" size={14} color="#b0a8c0" />
          <Text style={styles.chipText}>
            {currentProvince ? `Област ${currentProvince}` : 'Избери област ▾'}
          </Text>
          <Ionicons name="chevron-down" size={13} color="#b0a8c0" />
        </Pressable>

        <Pressable
          onPress={() => openEditModal('height', 'Височина', userData?.height)}
          style={styles.chip}
        >
          <MaterialCommunityIcons name="ruler" size={14} color="#b0a8c0" />
          <Text style={styles.chipText}>
            {userData?.height ? `${userData.height} см` : 'Височина +'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => openEditModal('occupation', 'Работа', userData?.occupation)}
          style={styles.chip}
        >
          <Ionicons name="briefcase-outline" size={14} color="#b0a8c0" />
          <Text style={styles.chipText}>{userData?.occupation || 'Работа +'}</Text>
        </Pressable>
      </ScrollView>

      {/* Секция „Моите снимки“ */}
      <View style={{ marginBottom: 30 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 15 }}>
          <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff' }}>Моите снимки</Text>
          {uploadingPhoto && <ActivityIndicator size="small" color="#9b51e0" />}
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' }}>
          {slots.map((img, index) => {
            const hasImage = img && img.trim() !== '';

            return (
              <View
                key={index}
                style={{
                  width: '31%',
                  height: 130,
                  borderRadius: 14,
                  backgroundColor: '#2b233c',
                  overflow: 'hidden',
                  position: 'relative',
                  borderWidth: index === 0 && hasImage ? 2 : 0,
                  borderColor: '#9b51e0',
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              >
                {hasImage ? (
                  <Pressable onPress={() => handlePhotoPress(index)} style={{ width: '100%', height: '100%' }}>
                    <Image source={{ uri: img }} style={{ width: '100%', height: '100%', resizeMode: 'cover' }} />

                    {index === 0 && (
                      <View
                        style={{
                          position: 'absolute',
                          bottom: 4,
                          left: 4,
                          backgroundColor: 'rgba(155,81,224,0.9)',
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: 6,
                        }}
                      >
                        <Text style={{ color: '#fff', fontSize: 9, fontWeight: 'bold' }}>Основна</Text>
                      </View>
                    )}
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={handlePickImage}
                    disabled={uploadingPhoto}
                    style={{ width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}
                  >
                    <View
                      style={{
                        backgroundColor: '#9b51e0',
                        width: 44,
                        height: 44,
                        borderRadius: 22,
                        justifyContent: 'center',
                        alignItems: 'center',
                        shadowColor: '#000',
                        shadowOpacity: 0.5,
                        elevation: 6,
                      }}
                    >
                      <Text style={{ color: '#ffffff', fontSize: 26, fontWeight: 'bold', marginTop: -2 }}>+</Text>
                    </View>
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      </View>

      {/* Моментно настроение */}
      <View style={{ marginBottom: 25 }}>
        <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff', marginBottom: 10 }}>
          Моментно настроение
        </Text>
        <Text style={{ fontSize: 13, color: '#b0a8c0', marginBottom: 15 }}>
          Избери статус за повод за разговор с останалите:
        </Text>

        <View style={styles.accordionContainer}>
          <Pressable style={styles.accordionHeader} onPress={toggleMoodAccordion}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View style={styles.accordionIconBox}>
                <Ionicons name="happy-outline" size={18} color="#fff" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.accordionTitle}>Твоето настроение</Text>
                <Text style={styles.accordionSubtitle}>
                  {userData?.mood ? userData.mood : 'Избери статус...'}
                </Text>
              </View>
            </View>

            <View style={[styles.arrowBadge, isMoodAccordionOpen && styles.arrowBadgeOpen]}>
              <Ionicons name={isMoodAccordionOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#fff" />
            </View>
          </Pressable>

          {isMoodAccordionOpen && (
            <View style={styles.accordionContent}>
              <View style={styles.optionsGrid}>
                {moodOptions.map((item, index) => {
                  const isSelected = userData?.mood === item.text;
                  return (
                    <Pressable
                      key={index}
                      style={[styles.optionButton, isSelected && styles.optionButtonSelected]}
                      onPress={() => handleSelectMood(item.text)}
                    >
                      <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>
                        {item.text}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      </View>

      {/* Избрани интереси */}
      {userData?.interests && userData.interests.length > 0 ? (
        <View style={{ marginBottom: 25 }}>
          <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#fff', marginBottom: 10 }}>
            ✨ Моите интереси
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {userData.interests.map((item, index) => (
              <View key={index} style={styles.selectedInterestChip}>
                <Text style={{ color: '#fff', fontSize: 13, fontWeight: '600' }}>{item}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Интереси и хобита */}
      <View style={{ marginBottom: 25 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff' }}>Интереси и хобита</Text>
          {suggestedInterests.length > 6 && (
            <Pressable onPress={() => setShowAllInterests(!showAllInterests)}>
              <Text style={{ color: '#9b51e0', fontSize: 14, fontWeight: 'bold' }}>
                {showAllInterests ? 'Скрий ▲' : 'Виж всички ▼'}
              </Text>
            </Pressable>
          )}
        </View>
        <Text style={{ fontSize: 13, color: '#b0a8c0', marginBottom: 15 }}>
          Избери до 8 интереса, за да привлекат хора с твоите вълнения:
        </Text>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(showAllInterests ? suggestedInterests : suggestedInterests.slice(0, 6)).map((item, index) => {
            const isSelected = userInterests.includes(item);
            return (
              <Pressable
                key={index}
                onPress={() => handleToggleInterest(item)}
                style={{
                  backgroundColor: isSelected ? '#9b51e0' : '#2b233c',
                  paddingVertical: 8,
                  paddingHorizontal: 14,
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: isSelected ? '#b084e9' : '#3c3254',
                }}
              >
                <Text style={{ color: isSelected ? '#fff' : '#b0a8c0', fontSize: 13, fontWeight: '600' }}>
                  {isSelected ? `✓ ${item}` : `+ ${item}`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* С кого искаш да излизаш? */}
      <View style={{ marginBottom: 25 }}>
        <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff', marginBottom: 10 }}>
          С кого искаш да излизаш?
        </Text>
        <Text style={{ fontSize: 13, color: '#b0a8c0', marginBottom: 15 }}>
          Промени кого да ти подава приложението:
        </Text>

        <View style={styles.accordionContainer}>
          <Pressable style={styles.accordionHeader} onPress={toggleDatingPrefAccordion}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View style={styles.accordionIconBox}>
                <Ionicons name="heart-outline" size={18} color="#fff" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.accordionTitle}>Предпочитания за срещи</Text>
                <Text style={styles.accordionSubtitle}>
                  {Array.isArray(userData?.datingPreferences) && userData.datingPreferences.length > 0
                    ? userData.datingPreferences
                        .map((val) => {
                          const found = datingPreferenceOptions.find((o) => o.value === val);
                          return found ? found.label : val;
                        })
                        .join(', ')
                    : 'Натисни тук за избор'}
                </Text>
              </View>
            </View>

            <View style={[styles.arrowBadge, isDatingPrefAccordionOpen && styles.arrowBadgeOpen]}>
              <Ionicons
                name={isDatingPrefAccordionOpen ? 'chevron-up' : 'chevron-down'}
                size={18}
                color="#fff"
              />
            </View>
          </Pressable>

          {isDatingPrefAccordionOpen && (
            <View style={styles.accordionContent}>
              <View style={styles.optionsGrid}>
                {datingPreferenceOptions.map((item) => {
                  const isSelected = Array.isArray(userData?.datingPreferences)
                    ? userData.datingPreferences.includes(item.value)
                    : false;
                  return (
                    <Pressable
                      key={item.value}
                      style={[styles.optionButton, isSelected && styles.optionButtonSelected]}
                      onPress={() => handleToggleDatingPreference(item.value)}
                    >
                      <Ionicons
                        name={item.icon}
                        size={15}
                        color={isSelected ? '#fff' : '#b0a8c0'}
                        style={{ marginRight: 6 }}
                      />
                      <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      </View>

      {/* За какво съм тук? */}
      <View style={{ marginBottom: 25 }}>
        <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff', marginBottom: 10 }}>
          За какво съм тук?
        </Text>
        <Text style={{ fontSize: 13, color: '#b0a8c0', marginBottom: 15 }}>
          Сподели целта си в приложението, за да я виждат другите:
        </Text>

        <View style={styles.accordionContainer}>
          <Pressable style={styles.accordionHeader} onPress={toggleLookingForAccordion}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
              <View style={styles.accordionIconBox}>
                <Ionicons name="sparkles" size={18} color="#fff" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.accordionTitle}>Твоето намерение</Text>
                <Text style={styles.accordionSubtitle}>
                  {userData?.lookingFor ? userData.lookingFor : 'Натисни тук за избор'}
                </Text>
              </View>
            </View>

            <View style={[styles.arrowBadge, isLookingForAccordionOpen && styles.arrowBadgeOpen]}>
              <Ionicons name={isLookingForAccordionOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#fff" />
            </View>
          </Pressable>

          {isLookingForAccordionOpen && (
            <View style={styles.accordionContent}>
              <View style={styles.optionsGrid}>
                {lookingForOptions.map((item, index) => {
                  const isSelected = userData?.lookingFor === item.label;
                  return (
                    <Pressable
                      key={index}
                      style={[styles.optionButton, isSelected && styles.optionButtonSelected]}
                      onPress={() => handleSelectLookingFor(item.label)}
                    >
                      <Ionicons
                        name={item.icon}
                        size={15}
                        color={isSelected ? '#fff' : '#b0a8c0'}
                        style={{ marginRight: 6 }}
                      />
                      <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      </View>

      {/* Моите въпроси (Промптове) */}
      <View style={{ marginBottom: 25 }}>
        <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#fff', marginBottom: 8 }}>
          Моите въпроси
        </Text>
        <Text style={{ fontSize: 13, color: '#b0a8c0', marginBottom: 14 }}>
          Натисни въпрос, за да избереш или промениш отговора си:
        </Text>

        <View style={{ gap: 10 }}>
          {PROMPT_TOPICS.map((topic) => {
            const savedPrompt = userPrompts.find((p) => p?.question === topic.question);
            const hasAnswer = Boolean(savedPrompt?.answer && savedPrompt.answer.trim());

            return (
              <Pressable key={topic.id} onPress={() => openPromptEditor(topic)} style={styles.promptEditCard}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={styles.promptEditQuestion}>{topic.question}</Text>
                  <Ionicons name="create-outline" size={18} color="#d4a5ff" />
                </View>
                <Text style={hasAnswer ? styles.promptEditAnswer : styles.promptEditPlaceholder}>
                  {hasAnswer ? savedPrompt.answer : 'Натисни, за да добавиш отговор...'}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Бутон Изход */}
      <Pressable
        onPress={() => {
          Alert.alert(
            'Изход от профила',
            'Сигурни ли сте, че искате да излезете от акаунта си?',
            [
              { text: 'Отказ', style: 'cancel' },
              {
                text: 'Изход',
                style: 'destructive',
                onPress: async () => {
                  try {
                    await AsyncStorage.removeItem('token');
                    if (setToken) {
                      setToken('');
                    }
                  } catch (error) {
                    console.error('Грешка при изход:', error);
                  }
                },
              },
            ]
          );
        }}
        style={styles.logoutButton}
      >
        <Text style={styles.logoutButtonText}>Изход от профила</Text>
      </Pressable>

      {/* МОДАЛ ЗА ИЗБОР НА ОБЛАСТ (28 БЪЛГАРСКИ ОБЛАСТИ) */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={provinceModalVisible}
        onRequestClose={() => setProvinceModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.dropdownModalContainer}>
            <View style={styles.dropdownHeader}>
              <Text style={styles.modalTitleNoMargin}>Избери област (28)</Text>
              <Pressable onPress={() => setProvinceModalVisible(false)} hitSlop={10}>
                <Ionicons name="close" size={24} color="#b0a8c0" />
              </Pressable>
            </View>

            <ScrollView style={styles.dropdownListScroll} showsVerticalScrollIndicator={true} nestedScrollEnabled={true}>
              {BULGARIAN_PROVINCES.map((province) => {
                const isSelected = currentProvince === province;
                return (
                  <Pressable
                    key={province}
                    onPress={() => handleSelectProvince(province)}
                    style={[styles.dropdownItem, isSelected && styles.dropdownItemSelected]}
                  >
                    <Text style={[styles.dropdownItemText, isSelected && styles.dropdownItemTextSelected]}>
                      {province}
                    </Text>
                    {isSelected && <Ionicons name="checkmark-circle" size={20} color="#ffffff" />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Модал за височина / работа */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={modalVisible}
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <Text style={styles.modalTitle}>Редакция: {editFieldTitle}</Text>

            <TextInput
              style={styles.modalInput}
              placeholder={`Въведете ${editFieldTitle.toLowerCase()}`}
              placeholderTextColor="#888"
              value={editFieldValue}
              onChangeText={setEditFieldValue}
              autoFocus={true}
            />

            <View style={styles.modalButtons}>
              <Pressable
                onPress={() => setModalVisible(false)}
                style={[styles.modalButton, { backgroundColor: '#3c3254' }]}
              >
                <Text style={{ color: '#fff', fontWeight: 'bold' }}>Отказ</Text>
              </Pressable>

              <Pressable
                onPress={handleSaveField}
                style={[styles.modalButton, { backgroundColor: '#9b51e0' }]}
              >
                <Text style={{ color: '#fff', fontWeight: 'bold' }}>Запиши</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Модал за редакция на промпт */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={Boolean(activePromptTopic)}
        onRequestClose={() => setActivePromptTopic(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContainer, { maxWidth: 360 }]}>
            <Text style={styles.modalTitle}>{activePromptTopic?.title}</Text>
            <Text style={{ color: '#c6b8e6', fontSize: 13, marginBottom: 12, textAlign: 'center' }}>
              {activePromptTopic?.question}
            </Text>

            <View style={{ gap: 8, marginBottom: 14 }}>
              {activePromptTopic?.options.map((opt) => {
                const isChosen = promptAnswerInput === opt;
                return (
                  <Pressable
                    key={opt}
                    onPress={() => handleSavePromptAnswer(opt)}
                    style={[styles.optionButton, isChosen && styles.optionButtonSelected]}
                  >
                    <Text style={[styles.optionText, isChosen && styles.optionTextSelected]}>{opt}</Text>
                  </Pressable>
                );
              })}
            </View>

            <TextInput
              style={[styles.modalInput, { marginBottom: 12, fontSize: 14 }]}
              placeholder="Или напиши свой отговор..."
              placeholderTextColor="#888"
              value={promptAnswerInput}
              onChangeText={setPromptAnswerInput}
            />

            <View style={styles.modalButtons}>
              <Pressable
                onPress={() => setActivePromptTopic(null)}
                style={[styles.modalButton, { backgroundColor: '#3c3254' }]}
              >
                <Text style={{ color: '#fff', fontWeight: 'bold' }}>Отказ</Text>
              </Pressable>

              <Pressable
                onPress={() => handleSavePromptAnswer(promptAnswerInput)}
                style={[styles.modalButton, { backgroundColor: '#9b51e0' }]}
              >
                <Text style={{ color: '#fff', fontWeight: 'bold' }}>Запиши</Text>
              </Pressable>
            </View>

            {Boolean(userPrompts.find((p) => p?.question === activePromptTopic?.question)?.answer) && (
              <Pressable onPress={() => handleSavePromptAnswer('')} style={{ marginTop: 12, alignItems: 'center' }}>
                <Text style={{ color: '#ff6b6b', fontSize: 13, fontWeight: '600' }}>Изчисти отговора</Text>
              </Pressable>
            )}
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
};

export default ProfileScreen;

const styles = StyleSheet.create({
  chip: {
    backgroundColor: '#2b233c',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginRight: 8,
    borderWidth: 1,
    borderColor: '#3c3254',
  },
  chipText: {
    color: '#e0dcee',
    fontSize: 13,
    fontWeight: '500',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContainer: {
    width: '100%',
    maxWidth: 320,
    backgroundColor: '#2b233c',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#3c3254',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#fff',
    marginBottom: 15,
    textAlign: 'center',
  },
  modalTitleNoMargin: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#fff',
  },
  dropdownModalContainer: {
    width: '100%',
    maxWidth: 350,
    maxHeight: '72%',
    backgroundColor: '#2b233c',
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    borderColor: '#433561',
  },
  dropdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  dropdownListScroll: {
    maxHeight: 390,
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#1a1625',
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#3c3254',
  },
  dropdownItemSelected: {
    backgroundColor: '#9b51e0',
    borderColor: '#b084e9',
  },
  dropdownItemText: {
    color: '#e0dcee',
    fontSize: 14.5,
    fontWeight: '600',
  },
  dropdownItemTextSelected: {
    color: '#ffffff',
    fontWeight: 'bold',
  },
  modalInput: {
    backgroundColor: '#1a1625',
    color: '#fff',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
    borderWidth: 1,
    borderColor: '#3c3254',
    marginBottom: 20,
  },
  modalButtons: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
  },
  selectedInterestChip: {
    backgroundColor: '#9b51e0',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#b084e9',
  },
  modalButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  accordionContainer: {
    backgroundColor: '#2b233c',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#3c3254',
    overflow: 'hidden',
  },
  accordionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 14,
  },
  accordionTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#fff',
  },
  accordionSubtitle: {
    fontSize: 13,
    color: '#9b51e0',
    marginTop: 2,
    fontWeight: '600',
  },
  accordionContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    borderTopWidth: 1,
    borderTopColor: '#3c3254',
    paddingTop: 12,
  },
  optionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  optionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1625',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#3c3254',
  },
  optionButtonSelected: {
    backgroundColor: '#9b51e0',
    borderColor: '#b084e9',
  },
  optionText: {
    color: '#b0a8c0',
    fontSize: 13,
    fontWeight: '600',
  },
  optionTextSelected: {
    color: '#fff',
    fontWeight: 'bold',
  },
  promptEditCard: {
    backgroundColor: '#2b233c',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#3c3254',
  },
  promptEditQuestion: {
    color: '#b0a8c0',
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
    marginRight: 8,
  },
  promptEditAnswer: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
    marginTop: 6,
  },
  promptEditPlaceholder: {
    color: '#9b51e0',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 6,
  },
  logoutButton: {
    marginTop: 5,
    marginBottom: 40,
    backgroundColor: '#2b233c',
    borderWidth: 1,
    borderColor: '#ff5252',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutButtonText: {
    color: '#ff6b6b',
    fontSize: 15,
    fontWeight: 'bold',
  },
});
