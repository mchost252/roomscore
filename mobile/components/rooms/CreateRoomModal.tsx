import React, { useState, useCallback } from 'react';
import { 
  View, Text, StyleSheet, Modal, ScrollView, TextInput, 
  TouchableOpacity, Switch, ActivityIndicator, StatusBar, Image, Alert
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from '../../utils/haptics';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown } from 'react-native-reanimated';
import api from '../../services/api';
import { uploadImage } from '../../services/cloudinaryService';

interface CreateRoomModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: (room: any) => void;
  isDark: boolean;
}

const primary = '#6366f1';
const accent = '#8b5cf6';
const cyan = '#06b6d4';
const gold = '#fbbf24';

export const CreateRoomModal: React.FC<CreateRoomModalProps> = ({ visible, onClose, onSuccess, isDark }) => {
  const insets = useSafeAreaInsets();
  
  // Colors
  const bg = isDark ? '#080810' : '#f8f9ff';
  const text = isDark ? '#ffffff' : '#0f172a';
  const textSub = isDark ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.55)';
  const textTert = isDark ? 'rgba(255,255,255,0.28)' : 'rgba(15,23,42,0.28)';
  const border = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';
  const inputBg = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)';
  const surf = isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)';

  // Form State
  const [modalStep, setModalStep] = useState<1 | 2>(1);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [maxMembers, setMaxMembers] = useState('20');
  const [duration, setDuration] = useState<'1_week' | '2_weeks' | '1_month'>('1_month');
  const [retention, setRetention] = useState(3);
  const [requireApproval, setRequireApproval] = useState(false);
  
  // Tasks state
  const [roomTasks, setRoomTasks] = useState<any[]>([]);
  const [showAddTask, setShowAddTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskType, setTaskType] = useState<'daily' | 'one-time' | 'custom'>('daily');
  const [taskDays, setTaskDays] = useState<number[]>([]);
  const [taskDueDate, setTaskDueDate] = useState('');
  const [taskPoints, setTaskPoints] = useState('5');
  const [taskHasThread, setTaskHasThread] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coverImage, setCoverImage] = useState<string | null>(null);
  const [roomDp, setRoomDp] = useState<string | null>(null);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [uploadingRoomDp, setUploadingRoomDp] = useState(false);

  const BACKDROP_PRESETS = [
    { id: null, label: 'Default', image: null },
    { id: 'nebula', label: 'Nebula', image: 'https://images.unsplash.com/photo-1462331940025-496dfbfc7564?w=200&q=80' },
    { id: 'ocean', label: 'Ocean', image: 'https://images.unsplash.com/photo-1498092651296-641e88c3b057?w=200&q=80' },
    { id: 'sunset', label: 'Sunset', image: 'https://images.unsplash.com/photo-1554629947-334ff61d85dc?w=200&q=80' },
    { id: 'forest', label: 'Forest', image: 'https://images.unsplash.com/photo-1448375240586-882707db888b?w=200&q=80' },
    { id: 'ember', label: 'Ember', image: 'https://images.unsplash.com/photo-1504198458649-3128b932f49e?w=200&q=80' },
  ];

  // The backend rejects task points outside 1-10. The old Deep Work preset sat
  // at 15, so tapping that built-in preset made room creation fail every time.
  const MAX_TASK_POINTS = 10;
  const MIN_TASK_POINTS = 1;
  const MAX_ROOM_MEMBERS = 100;
  const MIN_ROOM_MEMBERS = 2;
  const clampPoints = (value: number) =>
    Math.min(MAX_TASK_POINTS, Math.max(MIN_TASK_POINTS, Math.round(value) || MIN_TASK_POINTS));

  const PRESETS = [
    { title: 'Morning Standup', type: 'daily', points: 5, icon: 'sunny-outline', color: '#fbbf24' },
    { title: 'Log Workout', type: 'daily', points: 10, icon: 'barbell-outline', color: '#06b6d4' },
    { title: 'Deep Work (2h)', type: 'daily', points: 10, icon: 'headset-outline', color: '#8b5cf6' },
  ] as const;

  const handleAddPreset = (preset: typeof PRESETS[number]) => {
    const newTask = {
      id: Math.random().toString(),
      title: preset.title,
      type: preset.type,
      daysOfWeek: [],
      points: clampPoints(preset.points),
      hasThread: false,
    };
    setRoomTasks([newTask, ...roomTasks]);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };

  const handleAddTask = () => {
    if (!taskTitle.trim()) return;
    if (taskType === 'custom' && taskDays.length === 0) return;
    if (taskType === 'one-time' && !/^\d{4}-\d{2}-\d{2}$/.test(taskDueDate)) return;
    const newTask = {
      id: Math.random().toString(),
      title: taskTitle.trim(),
      type: taskType,
      daysOfWeek: taskType === 'custom' ? taskDays : [],
      dueDate: taskType === 'one-time' ? taskDueDate : undefined,
      points: clampPoints(parseInt(taskPoints, 10)),
      hasThread: taskHasThread,
    };
    setRoomTasks([newTask, ...roomTasks]);
    setTaskTitle('');
    setShowAddTask(false);
    setTaskHasThread(false);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const removeTask = (id: string) => {
    setRoomTasks(roomTasks.filter(t => t.id !== id));
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const toggleDay = (day: number) => {
    if (taskDays.includes(day)) {
      setTaskDays(taskDays.filter(d => d !== day));
    } else {
      setTaskDays([...taskDays, day].sort());
    }
  };

  const handlePickImage = useCallback(async (type: 'banner' | 'dp') => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: type === 'banner' ? [16, 9] : [1, 1],
        quality: 0.8,
      });

      if (result.canceled || !result.assets?.[0]?.uri) return;

      if (type === 'banner') {
        setUploadingBanner(true);
        const cloudinaryUrl = await uploadImage(result.assets[0].uri, 'roomscore/rooms');
        setCoverImage(cloudinaryUrl);
      } else {
        setUploadingRoomDp(true);
        const cloudinaryUrl = await uploadImage(result.assets[0].uri, 'roomscore/room-dp');
        setRoomDp(cloudinaryUrl);
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (error) {
      console.error('Image upload error:', error);
      Alert.alert('Error', 'Failed to upload room image. Please try again.');
    } finally {
      setUploadingBanner(false);
      setUploadingRoomDp(false);
    }
  }, []);

  const handleCREATE = async () => {
    if (!name.trim()) {
      setError('Mission Title is required');
      return;
    }

    try {
      setLoading(true);
      setError(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      const response = await api.post('/rooms', {
        name: name.trim(),
        description: description.trim() || undefined,
        isPublic,
        requireApproval,
        maxMembers: Math.min(MAX_ROOM_MEMBERS, Math.max(MIN_ROOM_MEMBERS, parseInt(maxMembers, 10) || 20)),
        duration,
        chatRetentionDays: retention,
        coverImage: coverImage || undefined,
        roomDp: roomDp || undefined,
        tasks: roomTasks.map(t => ({
          title: t.title,
          description: t.description,
          taskType: t.type,
          daysOfWeek: t.daysOfWeek,
          dueDate: t.dueDate,
          points: t.points,
          hasThread: t.hasThread || false,
        })),
      });

      onSuccess(response.data.room);
      resetForm();
    } catch (err: any) {
      // The API returns a per-field list; showing only the generic message left
      // users with an unexplained failure and nothing to act on.
      const fieldErrors = err?.response?.data?.errors;
      if (Array.isArray(fieldErrors) && fieldErrors.length > 0) {
        const detail = fieldErrors
          .map((e: any) => {
            const field = String(e?.field || '').replace(/^tasks\.\d+\./, '');
            const pretty = field
              .replace(/([A-Z])/g, ' $1')
              .replace(/^./, c => c.toUpperCase())
              .trim();
            return pretty ? `${pretty}: ${e.message}` : e.message;
          })
          .join('\n');
        setError(detail);
      } else {
        setError(err?.response?.data?.message || 'Failed to create room');
      }
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setModalStep(1);
    setName('');
    setDescription('');
    setIsPublic(false);
    setRequireApproval(false);
    setMaxMembers('20');
    setRoomTasks([]);
    setTaskTitle('');
    setTaskType('daily');
    setTaskDays([]);
    setTaskDueDate('');
    setTaskPoints('5');
    setTaskHasThread(false);
    setCoverImage(null);
    setRoomDp(null);
    setUploadingBanner(false);
    setUploadingRoomDp(false);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[s.modalContainer, { backgroundColor: bg }]}>
        <StatusBar barStyle="light-content" />

        {/* Tactical Header */}
        <LinearGradient colors={[primary, '#4f46e5']} style={s.modalTacticalHeader}>
          <View style={s.modalHeaderContent}>
            <TouchableOpacity
              onPress={() => modalStep === 2 ? setModalStep(1) : onClose()}
              style={s.modalTacticalClose}
            >
              <Ionicons name={modalStep === 2 ? "chevron-back" : "close"} size={24} color="#FFF" />
            </TouchableOpacity>
            
            <View style={{ alignItems: 'center' }}>
              <Text style={s.modalStepTitle}>{modalStep === 1 ? 'NEW ROOM' : 'ADD DETAILS'}</Text>
              <Text style={s.modalTacticalSubtitle}>{modalStep === 1 ? 'Step 1: CREATEment Briefing' : 'Step 2: Operational Tasks'}</Text>
            </View>

            {modalStep === 1 ? (
              <TouchableOpacity
                onPress={() => name.trim() && setModalStep(2)}
                style={[s.modalTacticalCreate, { opacity: !name.trim() ? 0.6 : 1 }]}
              >
                <Text style={s.modalCreateText}>NEXT</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity onPress={handleCREATE} disabled={loading} style={s.modalTacticalCreate}>
                {loading ? <ActivityIndicator size="small" color={primary} /> : <Text style={s.modalCreateText}>CREATE</Text>}
              </TouchableOpacity>
            )}
          </View>
        </LinearGradient>

        {error && (
          <View style={s.errorBadge}>
            <Text style={s.errorText}>{error}</Text>
          </View>
        )}

        {modalStep === 1 ? (
          <ScrollView style={s.modalContent} contentContainerStyle={s.modalContentContainer} showsVerticalScrollIndicator={false}>
            {/* Step 1 Content */}
            <View style={[s.formSection, { backgroundColor: surf }]}>
              <View style={s.sectionHeader}>
                <Ionicons name="flag" size={16} color={primary} />
                <Text style={[s.sectionTitle, { color: textSub }]}>IDENTIFICATION</Text>
              </View>
              
              <View style={s.formGroup}>
                <Text style={[s.formLabel, { color: textTert }]}>OPERATION NAME</Text>
                <TextInput
                  style={[s.formInput, { backgroundColor: inputBg, borderColor: border, color: text }]}
                  value={name}
                  onChangeText={setName}
                  placeholder="Operation: Zero Gravity"
                  placeholderTextColor={textTert}
                />
              </View>

              <View style={s.formGroup}>
                <Text style={[s.formLabel, { color: textTert }]}>MISSION SUMMARY</Text>
                <TextInput
                  style={[s.formInput, s.formTextArea, { backgroundColor: inputBg, borderColor: border, color: text }]}
                  value={description}
                  onChangeText={setDescription}
                  placeholder="Room description..."
                  placeholderTextColor={textTert}
                  multiline
                  numberOfLines={3}
                />
              </View>
            </View>

            <View style={[s.formSection, { backgroundColor: surf }]}>
              <View style={s.sectionHeader}>
                <Ionicons name="shield" size={16} color={accent} />
                <Text style={[s.sectionTitle, { color: textSub }]}>VISIBILITY</Text>
              </View>

              <View style={s.visibilityToggleRow}>
                <TouchableOpacity onPress={() => setIsPublic(true)} style={[s.visBtn, isPublic && { backgroundColor: `${primary}20`, borderColor: primary }]}>
                  <Ionicons name="globe" size={24} color={isPublic ? primary : textTert} />
                  <Text style={[s.visLabel, { color: isPublic ? text : textSub }]}>PUBLIC</Text>
                  <Text style={s.visDesc}>Visible to everyone</Text>
                </TouchableOpacity>

                <TouchableOpacity onPress={() => setIsPublic(false)} style={[s.visBtn, !isPublic && { backgroundColor: `${accent}20`, borderColor: accent }]}>
                  <Ionicons name="lock-closed" size={24} color={!isPublic ? accent : textTert} />
                  <Text style={[s.visLabel, { color: !isPublic ? text : textSub }]}>PRIVATE</Text>
                  <Text style={s.visDesc}>Invite only access</Text>
                </TouchableOpacity>
              </View>

              <View style={[s.formToggleRow, { marginTop: 16 }]}>
                <View>
                  <Text style={[s.formLabel, { color: textTert, marginBottom: 2 }]}>ADMIN APPROVAL</Text>
                  <Text style={{ fontSize: 11, color: textTert }}>Review join requests</Text>
                </View>
                <Switch value={requireApproval} onValueChange={setRequireApproval} trackColor={{ false: '#333', true: primary }} />
              </View>
            </View>

            <View style={[s.formSection, { backgroundColor: surf }]}>
              <View style={s.sectionHeader}>
                <Ionicons name="settings" size={16} color={gold} />
                <Text style={[s.sectionTitle, { color: textSub }]}>LOGISTICS</Text>
              </View>
              
              <View style={s.formGroup}>
                <Text style={[s.formLabel, { color: textTert }]}>CREATEMENT DURATION</Text>
                <View style={s.durationRow}>
                  {(['1_week', '2_weeks', '1_month'] as const).map((d) => (
                    <TouchableOpacity key={d} onPress={() => setDuration(d)} style={[s.durationChip, { backgroundColor: duration === d ? primary : inputBg }]}>
                      <Text style={[s.durationChipText, { color: duration === d ? '#fff' : textSub }]}>{d.replace('_', ' ').toUpperCase()}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={[s.formGroup, { flex: 1 }]}>
                  <Text style={[s.formLabel, { color: textTert }]}>MAX UNIT SIZE</Text>
                  <TextInput style={[s.formInput, { backgroundColor: inputBg, borderColor: border, color: text }]} value={maxMembers} onChangeText={setMaxMembers} keyboardType="numeric" />
                </View>
                <View style={[s.formGroup, { flex: 1 }]}>
                  <Text style={[s.formLabel, { color: textTert }]}>RETENTION (DAYS)</Text>
                  <View style={s.retentionControl}>
                    <TouchableOpacity onPress={() => setRetention(Math.max(1, retention - 1))} style={s.retentionBtn}><Ionicons name="remove" size={18} color={text} /></TouchableOpacity>
                    <Text style={[s.retentionValue, { color: text }]}>{retention}</Text>
                    <TouchableOpacity onPress={() => setRetention(Math.min(5, retention + 1))} style={s.retentionBtn}><Ionicons name="add" size={18} color={text} /></TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>

            <View style={[s.formSection, { backgroundColor: surf }]}>
              <View style={s.sectionHeader}>
                <Ionicons name="image" size={16} color={accent} />
                <Text style={[s.sectionTitle, { color: textSub }]}>ROOM BACKDROP</Text>
              </View>
              <View style={s.backdropGrid}>
                {BACKDROP_PRESETS.map((preset) => (
                  <TouchableOpacity
                    key={preset.label}
                    disabled={preset.id !== null}
                    onPress={() => { setCoverImage(preset.id); Haptics.selectionAsync(); }}
                    style={[
                      s.backdropOption,
                      coverImage === preset.id && { borderColor: primary, borderWidth: 2 },
                      preset.id !== null && { opacity: 0.5 }
                    ]}
                  >
                    <View style={[s.backdropPreview, { backgroundColor: surf }]}>
                      {preset.image ? (
                        <Image source={{ uri: preset.image }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                      ) : (
                        <View style={[s.backdropPreviewInner, { backgroundColor: inputBg }]} />
                      )}
                    </View>
                    <Text style={[s.backdropLabel, { color: textSub }]}>{preset.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity
                onPress={() => handlePickImage('banner')}
                disabled={uploadingBanner}
                style={[s.imageSelectButton, { backgroundColor: inputBg, borderColor: border }]}
              >
                {uploadingBanner ? (
                  <ActivityIndicator size="small" color={primary} />
                ) : (
                  <>
                    <Ionicons name="cloud-upload-outline" size={18} color={primary} />
                    <Text style={[s.imageSelectText, { color: text }]}>
                      {coverImage ? 'Change banner image' : 'Upload custom banner'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              {coverImage ? (
                <View style={[s.previewWrap, { borderColor: border }]}>
                  <Image source={{ uri: coverImage }} style={s.previewImage} resizeMode="cover" />
                </View>
              ) : null}
            </View>

            <View style={[s.formSection, { backgroundColor: surf }]}>
              <View style={s.sectionHeader}>
                <Ionicons name="person-circle" size={16} color={cyan} />
                <Text style={[s.sectionTitle, { color: textSub }]}>ROOM DISPLAY PICTURE</Text>
              </View>

              <TouchableOpacity
                onPress={() => handlePickImage('dp')}
                disabled={uploadingRoomDp}
                style={[s.imageSelectButton, { backgroundColor: inputBg, borderColor: border }]}
              >
                {uploadingRoomDp ? (
                  <ActivityIndicator size="small" color={cyan} />
                ) : (
                  <>
                    <Ionicons name="image-outline" size={18} color={cyan} />
                    <Text style={[s.imageSelectText, { color: text }]}>
                      {roomDp ? 'Change display picture' : 'Upload room DP'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>

              {roomDp ? (
                <View style={[s.dpPreviewWrap, { borderColor: border }]}>
                  <Image source={{ uri: roomDp }} style={s.dpPreviewImage} resizeMode="cover" />
                </View>
              ) : null}
            </View>
            <View style={{ height: 60 }} />
          </ScrollView>
        ) : (
          <View style={{ flex: 1 }}>
            <ScrollView style={s.modalContent} contentContainerStyle={s.modalContentContainer}>
              
              {/* Quick Presets */}
              <View style={{ marginBottom: 24 }}>
                <Text style={[s.sectionTitle, { color: textSub, marginBottom: 12 }]}>QUICK PRESETS</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                  {PRESETS.map((p, idx) => (
                    <TouchableOpacity 
                      key={idx} 
                      style={[s.presetCard, { backgroundColor: surf, borderColor: border }]}
                      onPress={() => handleAddPreset(p)}
                    >
                      <View style={[s.presetIconWrap, { backgroundColor: `${p.color}20` }]}>
                        <Ionicons name={p.icon as any} size={16} color={p.color} />
                      </View>
                      <Text style={[s.presetTitle, { color: text }]}>{p.title}</Text>
                      <Text style={[s.presetSub, { color: textTert }]}>+{p.points} PTS</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              <View style={s.taskListContainer}>
                {roomTasks.length === 0 ? (
                  <View style={s.emptyTasksBox}>
                    <Ionicons name="list" size={40} color={textTert} />
                    <Text style={[s.emptyTasksText, { color: textSub }]}>No tasks defined yet.</Text>
                  </View>
                ) : (
                  roomTasks.map((t) => (
                    <View key={t.id} style={[s.taskItem, { backgroundColor: surf, borderColor: border }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={[s.taskItemTitle, { color: text }]}>{t.title}</Text>
                        <Text style={[s.taskItemSub, { color: primary }]}>{t.type.toUpperCase()}  <Text style={{color: textTert}}>•  {t.points} PTS</Text>{t.hasThread ? <Text style={{ color: cyan }}>  •  THREAD</Text> : null}</Text>
                      </View>
                      <TouchableOpacity onPress={() => removeTask(t.id)} style={s.taskDeleteBtn}>
                        <Ionicons name="trash-outline" size={20} color="#ef4444" />
                      </TouchableOpacity>
                    </View>
                  ))
                )}
              </View>

              {showAddTask ? (
                <Animated.View entering={FadeInDown} style={[s.addTaskForm, { backgroundColor: surf, borderColor: primary }]}>
                  <Text style={[s.formLabel, { color: primary }]}>NEW TASK</Text>
                  
                  <Text style={[s.formLabel, { color: textTert, marginTop: 8 }]}>TITLE</Text>
                  <TextInput style={[s.formInput, { backgroundColor: inputBg, color: text, marginBottom: 12 }]} value={taskTitle} onChangeText={setTaskTitle} placeholder="Daily Morning Run" placeholderTextColor={textTert} autoFocus />
                  
                  <Text style={[s.formLabel, { color: textTert }]}>FREQUENCY</Text>
                  <View style={s.durationRow}>
                    {(['daily', 'custom', 'one-time'] as const).map((f) => (
                      <TouchableOpacity key={f} onPress={() => setTaskType(f)} style={[s.durationChip, { backgroundColor: taskType === f ? primary : inputBg }]}>
                        <Text style={[s.durationChipText, { color: taskType === f ? '#fff' : textSub }]}>{f.toUpperCase()}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  {taskType === 'custom' && (
                    <View style={s.daysRow}>
                      {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, i) => (
                        <TouchableOpacity
                          key={i}
                          onPress={() => toggleDay(i)}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: taskDays.includes(i) }}
                          accessibilityLabel={`Toggle day ${day}`}
                          style={[
                            s.dayBtn,
                            taskDays.includes(i)
                              ? { backgroundColor: cyan, borderColor: cyan }
                              : { backgroundColor: inputBg, borderColor: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.16)' },
                          ]}
                        >
                          <Text style={[s.dayBtnText, { color: taskDays.includes(i) ? '#fff' : text }]}>{day}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                  {taskType === 'one-time' && (
                    <TextInput style={[s.formInput, { backgroundColor: inputBg, color: text, marginTop: 8 }]}
                      value={taskDueDate} onChangeText={setTaskDueDate} placeholder="Date (YYYY-MM-DD)" placeholderTextColor={textTert} />
                  )}
                  
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12, marginTop: 16 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.formLabel, { color: textTert }]}>POINTS</Text>
                      <TextInput style={[s.formInput, { backgroundColor: inputBg, color: text }]} value={taskPoints} onChangeText={setTaskPoints} keyboardType="numeric" />
                    </View>
                    <TouchableOpacity onPress={handleAddTask} style={s.confirmTaskBtn}><Text style={s.confirmTaskBtnText}>ADD TASK</Text></TouchableOpacity>
                  </View>

                  {/* Task Thread opt-in (default OFF) */}
                  <TouchableOpacity
                    style={[s.threadRow, { backgroundColor: inputBg, borderColor: taskHasThread ? primary : border }]}
                    onPress={() => setTaskHasThread(v => !v)}
                    activeOpacity={0.8}
                  >
                    <View style={[s.threadIconWrap, { backgroundColor: taskHasThread ? primary : 'transparent' }]}>
                      <Ionicons name="chatbubbles-outline" size={18} color={taskHasThread ? '#fff' : textTert} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[s.threadTitle, { color: text }]}>Task Thread</Text>
                      <Text style={[s.threadSub, { color: textTert, marginTop: 2 }]}>Members can discuss & post proof</Text>
                    </View>
                    <View style={[s.switchTrack, { backgroundColor: taskHasThread ? primary : 'rgba(0,0,0,0.12)' }]}>
                      <View style={[s.switchThumb, { transform: [{ translateX: taskHasThread ? 18 : 0 }] }]} />
                    </View>
                  </TouchableOpacity>
                </Animated.View>
              ) : (
                <TouchableOpacity onPress={() => setShowAddTask(true)} style={s.addTaskBtn}>
                  <Ionicons name="add-circle" size={24} color={primary} />
                  <Text style={[s.addTaskBtnText, { color: primary }]}>CREATE CUSTOM TASK</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
            
            <TouchableOpacity onPress={handleCREATE} style={[s.CREATEBottomBtn, { marginBottom: insets.bottom + 20 }]}>
              <LinearGradient colors={[primary, accent]} style={s.CREATEBottomGradient}><Text style={s.CREATEBottomText}>CREATE ROOM</Text></LinearGradient>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
};

const s = StyleSheet.create({
  modalContainer: { flex: 1 },
  modalTacticalHeader: { paddingTop: 20, paddingBottom: 16, borderBottomLeftRadius: 24, borderBottomRightRadius: 24 },
  modalHeaderContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  modalTacticalClose: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  modalStepTitle: { color: '#FFF', fontSize: 16, fontWeight: '900', letterSpacing: 1 },
  modalTacticalSubtitle: { color: 'rgba(255,255,255,0.7)', fontSize: 10, fontWeight: '700' },
  modalTacticalCreate: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.15)' },
  modalCreateText: { color: '#FFF', fontSize: 13, fontWeight: '900' },
  errorBadge: { backgroundColor: 'rgba(239,68,68,0.2)', padding: 12, marginHorizontal: 20, marginTop: 20, borderRadius: 12 },
  errorText: { color: '#ef4444', fontSize: 13, fontWeight: '700', textAlign: 'center' },
  modalContent: { flex: 1 },
  modalContentContainer: { padding: 20 },
  formSection: { padding: 16, borderRadius: 16, marginBottom: 16 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 16 },
  sectionTitle: { fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  formGroup: { marginBottom: 16 },
  formLabel: { fontSize: 10, fontWeight: '800', marginBottom: 8, letterSpacing: 0.5 },
  formInput: { paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, borderWidth: 1, fontSize: 15 },
  formTextArea: { height: 100, textAlignVertical: 'top' },
  visibilityToggleRow: { flexDirection: 'row', gap: 12 },
  visBtn: { flex: 1, padding: 16, borderRadius: 16, borderWidth: 1.5, borderColor: 'transparent', alignItems: 'center' },
  visLabel: { fontSize: 13, fontWeight: '800', marginTop: 8 },
  visDesc: { fontSize: 10, color: 'rgba(255,255,255,0.4)', marginTop: 2, textAlign: 'center' },
  formToggleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  durationRow: { flexDirection: 'row', gap: 8 },
  durationChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  durationChipText: { fontSize: 10, fontWeight: '800' },
  retentionControl: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  retentionBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' },
  retentionValue: { fontSize: 16, fontWeight: '900' },
  taskListContainer: { marginBottom: 20 },
  emptyTasksBox: { alignItems: 'center', padding: 40 },
  emptyTasksText: { fontSize: 14, fontWeight: '700', marginTop: 12 },
  taskItem: { flexDirection: 'row', alignItems: 'center', padding: 16, borderRadius: 16, borderWidth: 1, marginBottom: 10 },
  taskItemTitle: { fontSize: 15, fontWeight: '800' },
  taskItemSub: { fontSize: 11, fontWeight: '700', marginTop: 4, letterSpacing: 0.5 },
  taskDeleteBtn: { padding: 8, backgroundColor: 'rgba(239,68,68,0.1)', borderRadius: 10 },
  addTaskBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16, borderRadius: 16, borderStyle: 'dashed', borderWidth: 1.5, borderColor: primary },
  addTaskBtnText: { fontSize: 14, fontWeight: '800' },
  addTaskForm: { padding: 16, borderRadius: 16, borderWidth: 1.5, marginBottom: 16 },
  daysRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  // Border and label colour are supplied at render time from the theme tokens.
// These were hardcoded to translucent white, which made the day pills and
// their letters invisible in light mode until one was tapped.
  dayBtn: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  dayBtnText: { fontSize: 12, fontWeight: '800' },
  confirmTaskBtn: { backgroundColor: primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12, justifyContent: 'center' },
  confirmTaskBtnText: { color: '#fff', fontSize: 13, fontWeight: '900' },
  threadRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 16, gap: 10 },
  threadIconWrap: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  threadTitle: { fontSize: 14, fontWeight: '700' },
  threadSub: { fontSize: 11 },
  switchTrack: { width: 40, height: 22, borderRadius: 11, padding: 2, justifyContent: 'center' },
  switchThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff' },
  CREATEBottomBtn: { marginHorizontal: 20, marginTop: 10 },
  CREATEBottomGradient: { paddingVertical: 18, borderRadius: 16, alignItems: 'center', shadowColor: primary, shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.3, shadowRadius: 16 },
  CREATEBottomText: { color: '#fff', fontSize: 15, fontWeight: '900', letterSpacing: 1 },
  presetCard: { padding: 14, borderRadius: 16, borderWidth: 1, width: 140 },
  presetIconWrap: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  presetTitle: { fontSize: 13, fontWeight: '800', marginBottom: 4 },
  presetSub: { fontSize: 11, fontWeight: '700' },
  backdropGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  backdropOption: {
    width: '30%', alignItems: 'center', gap: 6,
    borderRadius: 12, borderWidth: 1.5, borderColor: 'transparent',
    paddingVertical: 8,
  },
  backdropPreview: {
    width: '100%', height: 48, borderRadius: 10, overflow: 'hidden',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)',
  },
  backdropPreviewInner: { flex: 1 },
  backdropLabel: { fontSize: 10, fontWeight: '700' },
  imageSelectButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 12,
  },
  imageSelectText: { fontSize: 12, fontWeight: '700' },
  previewWrap: {
    marginTop: 12,
    overflow: 'hidden',
    borderRadius: 14,
    borderWidth: 1,
  },
  previewImage: {
    width: '100%',
    height: 120,
  },
  dpPreviewWrap: {
    marginTop: 12,
    alignSelf: 'center',
    overflow: 'hidden',
    borderRadius: 18,
    borderWidth: 1,
  },
  dpPreviewImage: {
    width: 96,
    height: 96,
    borderRadius: 18,
  },
});
