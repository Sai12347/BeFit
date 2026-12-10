import { useEffect, useState, useCallback } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiRequest } from '@/lib/api';
import { LoadingSpinner, EmptyState, ErrorState } from '@/components/ui';
import { todayString, formatDisplayDate, mealTypeLabel } from '@/lib/utils';
import { Meal, MealItem, Food, MEAL_TYPES, MealType } from '@/types';
import { Plus, Search, Trash2, X, ChevronLeft, ChevronRight, UtensilsCrossed, Camera, Sparkles } from 'lucide-react';

interface MealWithItems extends Meal {
  meal_items: (MealItem & { food: Food })[];
}

export function MealsPage() {
  const { profile } = useAuth();
  const [selectedDate, setSelectedDate] = useState(todayString());
  const [meals, setMeals] = useState<MealWithItems[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddFood, setShowAddFood] = useState<MealType | null>(null);
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [foods, setFoods] = useState<Food[]>([]);
  const [foodSearch, setFoodSearch] = useState('');

  const loadMeals = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error } = await apiRequest<{ data: MealWithItems[] }>(
      `/api/meals?date=${encodeURIComponent(selectedDate)}`
    );

    if (error) {
      setError(error);
    } else {
      setMeals(data?.data ?? []);
    }
    setLoading(false);
  }, [selectedDate]);

  const loadFoods = useCallback(async () => {
    const { data } = await apiRequest<{ data: Food[] }>('/api/foods');
    setFoods(data?.data ?? []);
  }, []);

  useEffect(() => {
    loadMeals();
  }, [loadMeals]);

  useEffect(() => {
    if (showAddFood) loadFoods();
  }, [showAddFood, loadFoods]);

  function changeDate(days: number) {
    const date = new Date(selectedDate + 'T00:00:00');
    date.setDate(date.getDate() + days);
    setSelectedDate(date.toISOString().split('T')[0]);
  }

  async function ensureMeal(mealType: MealType): Promise<string | null> {
    const meal = meals.find((m) => m.meal_type === mealType);
    if (meal) return meal.id;

    const { data, error } = await apiRequest<{ data: Meal }>('/api/meals', {
      method: 'POST',
      body: JSON.stringify({
        date: selectedDate,
        meal_type: mealType,
      }),
    });

    if (error || !data?.data) {
      setError(error || 'Could not create meal.');
      return null;
    }

    const newMeal = data.data;
    setMeals((prev) => [...prev, { ...newMeal, meal_items: [] }]);
    return newMeal.id;
  }

  async function addFoodToMeal(mealId: string, foodId: string, quantity: number) {
    const { error } = await apiRequest(`/api/meals/${mealId}/items`, {
      method: 'POST',
      body: JSON.stringify({ food_id: foodId, quantity }),
    });

    if (error) {
      setError(error);
    } else {
      await loadMeals();
    }
  }

  async function removeMealItem(itemId: string) {
    const { error } = await apiRequest(`/api/meal-items/${itemId}`, { method: 'DELETE' });
    if (error) {
      setError(error);
    } else {
      await loadMeals();
    }
  }

  async function updateQuantity(itemId: string, quantity: number) {
    if (quantity <= 0) {
      await removeMealItem(itemId);
      return;
    }
    const { error } = await apiRequest(`/api/meal-items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    });
    if (error) {
      setError(error);
    } else {
      await loadMeals();
    }
  }

  const totals = meals.reduce(
    (acc, meal) => {
      meal.meal_items?.forEach((item) => {
        const q = Number(item.quantity) || 1;
        acc.calories += item.food.calories * q;
        acc.protein += item.food.protein * q;
        acc.carbs += item.food.carbs * q;
        acc.fat += item.food.fat * q;
      });
      return acc;
    },
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  );

  const filteredFoods = foods.filter((f) =>
    f.name.toLowerCase().includes(foodSearch.toLowerCase())
  );

  const isToday = selectedDate === todayString();

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header with date navigation */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl md:text-3xl font-display font-bold text-neutral-800">Meals</h1>
          <p className="text-neutral-500 mt-1">{formatDisplayDate(selectedDate)}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setShowPhotoModal(true)}
            className="btn-primary text-sm py-2 px-3.5 flex items-center gap-1.5"
          >
            <Camera className="w-4 h-4" /> Snap Meal
          </button>
          <button onClick={() => changeDate(-1)} className="w-10 h-10 rounded-xl bg-white border border-neutral-200 hover:bg-neutral-50 flex items-center justify-center transition-colors">
            <ChevronLeft className="w-5 h-5" />
          </button>
          {!isToday && (
            <button onClick={() => setSelectedDate(todayString())} className="btn-secondary text-sm py-2">
              Today
            </button>
          )}
          <button onClick={() => changeDate(1)} className="w-10 h-10 rounded-xl bg-white border border-neutral-200 hover:bg-neutral-50 flex items-center justify-center transition-colors">
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {error && <ErrorState message={error} />}

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <LoadingSpinner size="lg" />
        </div>
      ) : (
        <>
          {/* Daily totals summary */}
          <div className="card p-5">
            <div className="grid grid-cols-4 gap-4 text-center">
              <div>
                <div className="text-2xl font-display font-bold text-primary-600">{Math.round(totals.calories)}</div>
                <div className="text-xs text-neutral-400 mt-0.5">Calories</div>
              </div>
              <div>
                <div className="text-2xl font-display font-bold text-blue-500">{Math.round(totals.protein)}</div>
                <div className="text-xs text-neutral-400 mt-0.5">Protein (g)</div>
              </div>
              <div>
                <div className="text-2xl font-display font-bold text-amber-500">{Math.round(totals.carbs)}</div>
                <div className="text-xs text-neutral-400 mt-0.5">Carbs (g)</div>
              </div>
              <div>
                <div className="text-2xl font-display font-bold text-rose-400">{Math.round(totals.fat)}</div>
                <div className="text-xs text-neutral-400 mt-0.5">Fat (g)</div>
              </div>
            </div>
          </div>

          {/* Meal sections */}
          <div className="space-y-4">
            {MEAL_TYPES.map((mealType) => {
              const meal = meals.find((m) => m.meal_type === mealType);
              const items = meal?.meal_items ?? [];
              const mealCalories = items.reduce((sum, item) => sum + item.food.calories * (Number(item.quantity) || 1), 0);

              return (
                <div key={mealType} className="card overflow-hidden">
                  <div className="flex items-center justify-between p-4 border-b border-neutral-100">
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">
                        {mealType === 'breakfast' ? '🌅' : mealType === 'lunch' ? '☀️' : mealType === 'dinner' ? '🌙' : '🍎'}
                      </span>
                      <div>
                        <h3 className="font-display font-semibold text-neutral-800">{mealTypeLabel(mealType)}</h3>
                        <p className="text-xs text-neutral-400">{Math.round(mealCalories)} kcal</p>
                      </div>
                    </div>
                    <button
                      onClick={() => setShowAddFood(mealType)}
                      className="w-9 h-9 rounded-xl bg-primary-50 hover:bg-primary-100 text-primary-600 flex items-center justify-center transition-colors"
                    >
                      <Plus className="w-5 h-5" />
                    </button>
                  </div>

                  {items.length > 0 ? (
                    <div className="divide-y divide-neutral-100">
                      {items.map((item) => (
                        <div key={item.id} className="flex items-center gap-3 p-4 hover:bg-neutral-50 transition-colors">
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-neutral-800 truncate">{item.food.name}</div>
                            <div className="text-xs text-neutral-400">{item.food.serving_size}</div>
                          </div>
                          <div className="flex items-center gap-1.5 bg-neutral-100 rounded-lg p-0.5">
                            <button
                              onClick={() => updateQuantity(item.id, Number(item.quantity) - 0.5)}
                              className="w-7 h-7 rounded-md bg-white text-neutral-600 hover:bg-neutral-50 flex items-center justify-center text-sm font-bold transition-colors"
                            >
                              -
                            </button>
                            <span className="text-sm font-semibold text-neutral-700 w-10 text-center">
                              {Number(item.quantity).toString()}
                            </span>
                            <button
                              onClick={() => updateQuantity(item.id, Number(item.quantity) + 0.5)}
                              className="w-7 h-7 rounded-md bg-white text-neutral-600 hover:bg-neutral-50 flex items-center justify-center text-sm font-bold transition-colors"
                            >
                              +
                            </button>
                          </div>
                          <div className="text-right w-16">
                            <div className="text-sm font-semibold text-neutral-800">
                              {Math.round(item.food.calories * (Number(item.quantity) || 1))}
                            </div>
                            <div className="text-xs text-neutral-400">kcal</div>
                          </div>
                          <button
                            onClick={() => removeMealItem(item.id)}
                            className="w-8 h-8 rounded-lg text-neutral-300 hover:text-red-500 hover:bg-red-50 flex items-center justify-center transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4">
                      <p className="text-sm text-neutral-400">No items added yet.</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {meals.length === 0 && (
            <EmptyState
              icon={<UtensilsCrossed className="w-8 h-8" />}
              title="No meals for this day"
              description="Tap the + button on any meal type above to start adding foods."
            />
          )}
        </>
      )}

      {/* Add food modal */}
      {showAddFood && (
        <AddFoodModal
          mealType={showAddFood}
          foods={filteredFoods}
          search={foodSearch}
          onSearchChange={setFoodSearch}
          onClose={() => setShowAddFood(null)}
          onAdd={async (foodId, quantity) => {
            const mealId = await ensureMeal(showAddFood);
            if (mealId) {
              await addFoodToMeal(mealId, foodId, quantity);
              setShowAddFood(null);
            }
          }}
        />
      )}

      {/* Snap a meal AI photo modal */}
      {showPhotoModal && (
        <SnapMealModal
          date={selectedDate}
          onClose={() => setShowPhotoModal(false)}
          onLogged={async () => {
            setShowPhotoModal(false);
            await loadMeals();
          }}
        />
      )}
    </div>
  );
}

function SnapMealModal({
  date,
  onClose,
  onLogged,
}: {
  date: string;
  onClose: () => void;
  onLogged: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [base64, setBase64] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState('image/jpeg');
  const [note, setNote] = useState('');
  const [mealType, setMealType] = useState<MealType>('lunch');
  const [analyzing, setAnalyzing] = useState(false);
  const [logging, setLogging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{
    name: string;
    serving_size: string;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    category: string;
    summary: string;
  } | null>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setEstimate(null);
    setMimeType(file.type || 'image/jpeg');

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setPreview(dataUrl);
      const commaIdx = dataUrl.indexOf(',');
      setBase64(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.readAsDataURL(file);
  }

  async function analyzePhoto() {
    if (!base64) return;
    setAnalyzing(true);
    setError(null);
    const { data, error } = await apiRequest<{
      data: {
        name: string;
        serving_size: string;
        calories: number;
        protein: number;
        carbs: number;
        fat: number;
        category: string;
        summary: string;
      };
    }>('/api/ai/analyze-meal', {
      method: 'POST',
      body: JSON.stringify({ imageBase64: base64, mimeType, note }),
    });
    setAnalyzing(false);
    if (error || !data?.data) {
      setError(error || 'Failed to analyze meal photo.');
    } else {
      setEstimate(data.data);
    }
  }

  async function handleLog() {
    if (!estimate) return;
    setLogging(true);
    setError(null);
    const { error } = await apiRequest('/api/meals/quick-log', {
      method: 'POST',
      body: JSON.stringify({
        date,
        meal_type: mealType,
        food: {
          name: estimate.name,
          category: estimate.category || 'other',
          calories: estimate.calories,
          protein: estimate.protein,
          carbs: estimate.carbs,
          fat: estimate.fat,
          serving_size: estimate.serving_size,
        },
        quantity: 1,
      }),
    });
    setLogging(false);
    if (error) {
      setError(error);
    } else {
      onLogged();
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-neutral-900/40 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white w-full md:max-w-lg md:rounded-2xl rounded-t-2xl max-h-[88vh] overflow-y-auto animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-neutral-100 sticky top-0 bg-white z-10">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-primary-600" />
            <h3 className="font-display font-semibold text-neutral-800">Snap a Meal (Gemini Vision)</h3>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-neutral-100 flex items-center justify-center">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <label className="block border-2 border-dashed border-neutral-200 hover:border-primary-400 rounded-2xl p-5 text-center cursor-pointer transition-colors bg-neutral-50">
            <input type="file" accept="image/*" capture="environment" onChange={handleFileChange} className="hidden" />
            {preview ? (
              <img src={preview} alt="Meal preview" className="max-h-52 mx-auto rounded-xl object-cover" />
            ) : (
              <div className="space-y-2 py-4">
                <Camera className="w-8 h-8 text-primary-600 mx-auto" />
                <p className="text-sm font-medium text-neutral-700">Click to upload or snap a meal photo</p>
                <p className="text-xs text-neutral-400">Gemini AI will estimate calories &amp; macros</p>
              </div>
            )}
          </label>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (e.g. '2 chapatis with dal and salad')"
            className="input-field"
          />

          {error && <div className="bg-red-50 text-red-600 text-sm rounded-xl px-4 py-3">{error}</div>}

          {!estimate ? (
            <button
              onClick={analyzePhoto}
              disabled={!base64 || analyzing}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              {analyzing ? (
                <>
                  <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                  Analyzing with Gemini AI...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" /> Estimate Calories &amp; Macros
                </>
              )}
            </button>
          ) : (
            <div className="space-y-4 bg-primary-50/50 border border-primary-100 rounded-2xl p-4 animate-fade-in">
              <div>
                <label className="block text-xs font-medium text-neutral-600 mb-1">Detected Meal</label>
                <input
                  type="text"
                  value={estimate.name}
                  onChange={(e) => setEstimate({ ...estimate, name: e.target.value })}
                  className="input-field bg-white"
                />
                {estimate.summary && <p className="text-xs text-neutral-500 mt-1.5">{estimate.summary}</p>}
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div>
                  <label className="block text-[11px] text-neutral-500 mb-1">Calories</label>
                  <input
                    type="number"
                    value={estimate.calories}
                    onChange={(e) => setEstimate({ ...estimate, calories: Number(e.target.value) })}
                    className="input-field bg-white py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-500 mb-1">Protein (g)</label>
                  <input
                    type="number"
                    value={estimate.protein}
                    onChange={(e) => setEstimate({ ...estimate, protein: Number(e.target.value) })}
                    className="input-field bg-white py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-500 mb-1">Carbs (g)</label>
                  <input
                    type="number"
                    value={estimate.carbs}
                    onChange={(e) => setEstimate({ ...estimate, carbs: Number(e.target.value) })}
                    className="input-field bg-white py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-500 mb-1">Fat (g)</label>
                  <input
                    type="number"
                    value={estimate.fat}
                    onChange={(e) => setEstimate({ ...estimate, fat: Number(e.target.value) })}
                    className="input-field bg-white py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                  className="input-field bg-white flex-1 py-2.5 text-sm"
                >
                  <option value="breakfast">Breakfast</option>
                  <option value="lunch">Lunch</option>
                  <option value="dinner">Dinner</option>
                  <option value="snack">Snack</option>
                </select>
                <button
                  onClick={handleLog}
                  disabled={logging}
                  className="btn-primary flex-1 py-2.5 text-sm"
                >
                  {logging ? 'Logging...' : 'Log to Meal'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function AddFoodModal({
  mealType,
  foods,
  search,
  onSearchChange,
  onClose,
  onAdd,
}: {
  mealType: MealType;
  foods: Food[];
  search: string;
  onSearchChange: (v: string) => void;
  onClose: () => void;
  onAdd: (foodId: string, quantity: number) => void;
}) {
  const [selectedFood, setSelectedFood] = useState<Food | null>(null);
  const [quantity, setQuantity] = useState(1);

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-neutral-900/40 animate-fade-in" onClick={onClose}>
      <div
        className="bg-white w-full md:max-w-lg md:rounded-2xl rounded-t-2xl max-h-[85vh] flex flex-col animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-neutral-100">
          <h3 className="font-display font-semibold text-neutral-800">
            Add to {mealTypeLabel(mealType)}
          </h3>
          <button onClick={onClose} className="w-8 h-8 rounded-lg hover:bg-neutral-100 flex items-center justify-center transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search */}
        <div className="p-4 border-b border-neutral-100">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search foods..."
              className="input-field pl-11"
              autoFocus
            />
          </div>
        </div>

        {/* Food list */}
        <div className="flex-1 overflow-y-auto p-2">
          {foods.length === 0 ? (
            <p className="text-center text-neutral-400 py-8 text-sm">No foods found. Try a different search.</p>
          ) : (
            <div className="space-y-1">
              {foods.map((food) => (
                <button
                  key={food.id}
                  onClick={() => setSelectedFood(food)}
                  className={`w-full flex items-center justify-between p-3 rounded-xl text-left transition-colors ${
                    selectedFood?.id === food.id ? 'bg-primary-50' : 'hover:bg-neutral-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium text-neutral-800 truncate">{food.name}</div>
                    <div className="text-xs text-neutral-400">{food.serving_size} · {food.calories} kcal</div>
                  </div>
                  <div className="flex gap-1.5">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">{food.protein}g P</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-amber-50 text-amber-600">{food.carbs}g C</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-rose-50 text-rose-500">{food.fat}g F</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer with quantity and add button */}
        {selectedFood && (
          <div className="p-4 border-t border-neutral-100 bg-neutral-50 animate-slide-up">
            <div className="flex items-center justify-between mb-3">
              <div>
                <div className="font-medium text-neutral-800">{selectedFood.name}</div>
                <div className="text-xs text-neutral-400">
                  {Math.round(selectedFood.calories * quantity)} kcal · {Math.round(selectedFood.protein * quantity)}g protein
                </div>
              </div>
              <div className="flex items-center gap-1.5 bg-white rounded-lg p-0.5 border border-neutral-200">
                <button
                  onClick={() => setQuantity(Math.max(0.5, quantity - 0.5))}
                  className="w-8 h-8 rounded-md hover:bg-neutral-100 flex items-center justify-center text-sm font-bold"
                >
                  -
                </button>
                <span className="text-sm font-semibold w-10 text-center">{quantity}</span>
                <button
                  onClick={() => setQuantity(quantity + 0.5)}
                  className="w-8 h-8 rounded-md hover:bg-neutral-100 flex items-center justify-center text-sm font-bold"
                >
                  +
                </button>
              </div>
            </div>
            <button
              onClick={() => onAdd(selectedFood.id, quantity)}
              className="btn-primary w-full"
            >
              Add to {mealTypeLabel(mealType)}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
